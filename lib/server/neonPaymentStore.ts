import crypto from 'node:crypto';
import pg from 'pg';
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
import {
  hashApiKey,
  type AdminOverviewStats,
  type AtomicChildPanelResult,
  type AtomicCreditInput,
  type AtomicCreditResult,
  type AtomicOrderCancelResult,
  type AtomicOrderPlaceResult,
  type CatalogUpsertInput,
  type PaymentStore,
  type QrSessionRecord,
  type ServerOrderItemInput,
  type WalletLedgerEntry,
  type WalletPersistenceMode,
  type WalletSummary,
} from './paymentStore.ts';

export interface PgQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface PgClientLike {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<PgQueryResult<T>>;
  release(err?: Error | boolean): void;
}

export interface PgPoolLike {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<PgQueryResult<T>>;
  connect(): Promise<PgClientLike>;
  end?(): Promise<void>;
}

const { Pool } = pg;

function hashIdempotencyKey(prefix: string, rawValue: string): string {
  return crypto
    .createHash('sha256')
    .update(`${prefix}:${rawValue.trim().toUpperCase()}`, 'utf8')
    .digest('hex');
}

function parseBigIntPaise(val: unknown): number {
  const num = typeof val === 'bigint' ? Number(val) : typeof val === 'number' ? val : Number(String(val ?? '0'));
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new Error('Invalid integer paise value returned from PostgreSQL.');
  }
  return num;
}

function parseNonNegInt(val: unknown): number {
  const num = typeof val === 'number' ? val : Number(String(val ?? '0'));
  if (!Number.isSafeInteger(num) || num < 0) return 0;
  return num;
}

function toIsoString(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string' && val.length > 0) return new Date(val).toISOString();
  return new Date().toISOString();
}

function toEpochMs(val: unknown): number {
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function mapSessionRow(row: Record<string, unknown>): QrSessionRecord {
  const payableAmountPaise = parseBigIntPaise(row.payable_amount_paise);
  const amountPaise = parseBigIntPaise(row.amount_paise);
  const bonusPaise = parseBigIntPaise(row.bonus_paise);
  const totalCreditPaise = parseBigIntPaise(row.total_credit_paise);
  return {
    sessionId: String(row.session_id),
    uid: String(row.uid),
    email: String(row.email),
    mode: row.mode === 'direct_upi' ? 'direct_upi' : 'famgateway',
    externalOrderId: typeof row.external_order_id === 'string' ? row.external_order_id : undefined,
    payableAmountPaise,
    payableAmountInr: payableAmountPaise / 100,
    amountPaise,
    amountInr: amountPaise / 100,
    bonusRate: Number(row.bonus_rate ?? 0),
    bonusPaise,
    bonusInr: bonusPaise / 100,
    totalCreditPaise,
    totalCreditInr: totalCreditPaise / 100,
    status: row.status === 'paid' ? 'paid' : row.status === 'expired' ? 'expired' : 'pending',
    paymentRef: typeof row.payment_ref === 'string' ? row.payment_ref : undefined,
    creditedAt: row.credited_at ? toIsoString(row.credited_at) : undefined,
    createdAt: toEpochMs(row.created_at),
    expiresAt: toEpochMs(row.expires_at),
  };
}

function mapLedgerRow(row: Record<string, unknown>): WalletLedgerEntry {
  return Object.freeze({
    transactionId: String(row.transaction_id),
    uid: String(row.uid),
    provider: 'famgateway',
    sessionId: String(row.session_id),
    gatewayOrderId: String(row.gateway_order_id),
    transactionReference: String(row.transaction_reference),
    expectedAmountPaise: parseBigIntPaise(row.expected_amount_paise),
    verifiedAmountPaise: parseBigIntPaise(row.verified_amount_paise),
    currency: 'INR',
    bonusPaise: parseBigIntPaise(row.bonus_paise),
    totalCreditPaise: parseBigIntPaise(row.total_credit_paise),
    source: row.source === 'poll' ? 'poll' : 'webhook',
    status: 'completed',
    createdAt: toIsoString(row.created_at),
    verifiedAt: toIsoString(row.verified_at),
  });
}

const STATIC_SERVICE_META = new Map<number, SmmService>(SMM_SERVICES.map((s) => [s.id, s]));

const ORDER_SELECT_COLUMNS = `
  order_id, uid, service_id, service_name, platform, target_link,
  quantity, charge_paise, start_count, remains, status,
  drip_runs, drip_interval_minutes, refill_requested, refill_allowed, cancel_allowed,
  provider_name, provider_service_id, provider_order_id, dispatch_status,
  provider_cost_paise, profit_paise, failure_reason, last_synced_at,
  created_at
`;

function parseSignedBigIntPaise(val: unknown): number {
  const num = typeof val === 'bigint' ? Number(val) : typeof val === 'number' ? val : Number(String(val ?? '0'));
  if (!Number.isSafeInteger(num)) return 0;
  return num;
}

function mapOrderRow(row: Record<string, unknown>): SmmOrder {
  const chargePaise = parseBigIntPaise(row.charge_paise);
  const runs = row.drip_runs != null ? Number(row.drip_runs) : 0;
  const interval = row.drip_interval_minutes != null ? Number(row.drip_interval_minutes) : 60;
  const providerCostPaise = row.provider_cost_paise != null ? parseBigIntPaise(row.provider_cost_paise) : 0;
  const profitPaise =
    row.profit_paise != null ? parseSignedBigIntPaise(row.profit_paise) : chargePaise - providerCostPaise;
  const dispatchRaw = typeof row.dispatch_status === 'string' ? row.dispatch_status : 'manual';
  const dispatchStatus: OrderDispatchStatus =
    dispatchRaw === 'pending_dispatch' ||
    dispatchRaw === 'dispatched' ||
    dispatchRaw === 'dispatch_failed' ||
    dispatchRaw === 'synced' ||
    dispatchRaw === 'manual'
      ? dispatchRaw
      : 'manual';
  return {
    id: Number(row.order_id),
    uid: typeof row.uid === 'string' ? row.uid : undefined,
    serviceId: Number(row.service_id),
    serviceName: String(row.service_name),
    platform: String(row.platform) as Exclude<PlatformKey, 'All'>,
    link: String(row.target_link),
    quantity: Number(row.quantity),
    chargeInr: chargePaise / 100,
    startCount: Number(row.start_count ?? 0),
    remains: Number(row.remains ?? 0),
    status: String(row.status) as OrderStatus,
    createdAt: toIsoString(row.created_at).slice(0, 16).replace('T', ' '),
    dripFeed: runs >= 2 ? { runs, intervalMinutes: interval } : undefined,
    refillRequested: Boolean(row.refill_requested),
    refillAllowed: Boolean(row.refill_allowed),
    cancelAllowed: Boolean(row.cancel_allowed),
    providerName: typeof row.provider_name === 'string' ? row.provider_name : 'manual',
    providerServiceId: row.provider_service_id != null ? Number(row.provider_service_id) : null,
    providerOrderId: typeof row.provider_order_id === 'string' ? row.provider_order_id : null,
    dispatchStatus,
    providerCostInr: providerCostPaise / 100,
    profitInr: profitPaise / 100,
    failureReason: typeof row.failure_reason === 'string' ? row.failure_reason : null,
    lastSyncedAt: row.last_synced_at ? toIsoString(row.last_synced_at) : null,
  };
}

function mapCatalogRow(row: Record<string, unknown>): SmmService {
  const serviceId = Number(row.service_id);
  const meta = STATIC_SERVICE_META.get(serviceId);
  const rawKind = String(row.service_kind || 'legacy_restricted');
  const serviceKind: ServiceKind =
    rawKind === 'ad_campaign' || rawKind === 'traffic' ? rawKind : 'legacy_restricted';
  const rawType = String(row.service_type || 'Default');
  const type: SmmService['type'] =
    rawType === 'Custom Comments' || rawType === 'Drip-feed' ? rawType : 'Default';
  const providerRatePaise = parseBigIntPaise(row.provider_rate_per_1k_paise);
  const customerRatePaise = parseBigIntPaise(row.customer_rate_per_1k_paise);
  return {
    id: serviceId,
    platform: String(row.platform) as Exclude<PlatformKey, 'All'>,
    category: String(row.category),
    name: String(row.name),
    type,
    ratePer1kInr: customerRatePaise / 100,
    min: Number(row.min_qty),
    max: Number(row.max_qty),
    avgTime: String(row.avg_time || '0 - 1 hour'),
    startTime: String(row.start_time || '0 - 1 hour'),
    speed: String(row.speed || 'Automated'),
    refill: Boolean(row.refill_allowed),
    refillLabel: String(row.refill_label || 'Guaranteed'),
    cancel: Boolean(row.cancel_allowed),
    dropRate: String(row.drop_rate || '0%'),
    description: String(row.description || ''),
    featured: meta?.featured,
    rating: meta?.rating,
    reviewsCount: meta?.reviewsCount,
    serviceKind,
    isActive: Boolean(row.is_active),
    providerServiceId: row.provider_service_id != null ? Number(row.provider_service_id) : null,
    providerRatePer1kInr: providerRatePaise / 100,
    markupPercent: Number(row.markup_percent ?? 25),
  };
}

function mapNotificationRow(row: Record<string, unknown>): OrderNotification {
  const rawKind = String(row.kind || 'order_completed');
  const kind: OrderNotification['kind'] =
    rawKind === 'dispatch_failed_refunded' ||
    rawKind === 'partial_refunded' ||
    rawKind === 'ticket_replied'
      ? rawKind
      : 'order_completed';
  return {
    id: Number(row.notification_id),
    orderId: row.order_id != null ? Number(row.order_id) : null,
    kind,
    message: String(row.message),
    isRead: Boolean(row.is_read),
    createdAt: toIsoString(row.created_at),
  };
}

function mapInquiryRow(row: Record<string, unknown>): ContactInquiry {
  const rawStatus = String(row.status || 'New');
  const status: ContactInquiry['status'] =
    rawStatus === 'Reviewed' || rawStatus === 'Replied' || rawStatus === 'Closed' ? rawStatus : 'New';
  return {
    id: Number(row.inquiry_id),
    name: String(row.name),
    email: String(row.email),
    message: String(row.message),
    uid: typeof row.uid === 'string' ? row.uid : null,
    status,
    adminNote: typeof row.admin_note === 'string' ? row.admin_note : null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapTicketRow(row: Record<string, unknown>): SupportTicket {
  let messages: SupportTicket['messages'] = [];
  if (Array.isArray(row.messages_json)) {
    messages = row.messages_json as SupportTicket['messages'];
  } else if (typeof row.messages_json === 'string') {
    try {
      const parsed = JSON.parse(row.messages_json);
      if (Array.isArray(parsed)) messages = parsed;
    } catch {
      messages = [];
    }
  }
  return {
    id: Number(row.ticket_id),
    subject: String(row.subject),
    orderId: typeof row.order_id === 'string' && row.order_id ? row.order_id : undefined,
    category: String(row.category) as SupportTicket['category'],
    status: (String(row.status) as SupportTicket['status']) || 'Open',
    updatedAt: toIsoString(row.updated_at).slice(0, 16).replace('T', ' '),
    messages,
  };
}

function mapChildPanelRow(row: Record<string, unknown>): ChildPanelOrder {
  const pricePaise = parseBigIntPaise(row.monthly_price_paise);
  return {
    id: String(row.panel_id),
    domain: String(row.domain),
    currency: String(row.currency) as CurrencyCode,
    adminUsername: String(row.admin_username),
    monthlyPriceInr: pricePaise / 100,
    status: row.status === 'Active' ? 'Active' : 'Deploying',
    createdAt: toIsoString(row.created_at).slice(0, 10),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === '23505';
}

function isLocalDatabaseUrl(databaseUrl: string): boolean {
  try {
    const parsed = new URL(databaseUrl);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

export function isValidPostgresUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

const GLOBAL_POOL_KEY = '__pulsesmmNeonPool';

export function getOrCreateNeonPool(databaseUrl: string): pg.Pool {
  const g = globalThis as unknown as Record<string, pg.Pool | undefined>;
  if (g[GLOBAL_POOL_KEY]) return g[GLOBAL_POOL_KEY]!;
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 15_000,
    connectionTimeoutMillis: 10_000,
    ssl: isLocalDatabaseUrl(databaseUrl) ? false : { rejectUnauthorized: true },
  });
  g[GLOBAL_POOL_KEY] = pool;
  return pool;
}

/**
 * Durable server-authoritative PostgreSQL implementation of PaymentStore for Neon.
 * Uses parameterized SQL, BIGINT integer paise, row-level FOR UPDATE locks,
 * database UNIQUE constraints, and append-only immutable ledger tables.
 */
export class NeonPaymentStore implements PaymentStore {
  readonly persistenceMode: WalletPersistenceMode = 'neon_postgresql';
  readonly durable = true;

  private readonly pool: PgPoolLike;

  constructor(pool: PgPoolLike) {
    this.pool = pool;
  }

  async saveSession(record: QrSessionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO payment_sessions (
        session_id,
        uid,
        email,
        mode,
        external_order_id,
        payable_amount_paise,
        amount_paise,
        bonus_rate,
        bonus_paise,
        total_credit_paise,
        currency,
        status,
        payment_ref,
        credited_at,
        created_at,
        expires_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'INR', $11, $12, $13, $14, $15
      )`,
      [
        record.sessionId,
        record.uid,
        record.email,
        record.mode,
        record.externalOrderId ?? null,
        record.payableAmountPaise,
        record.amountPaise,
        record.bonusRate,
        record.bonusPaise,
        record.totalCreditPaise,
        record.status,
        record.paymentRef ?? null,
        record.creditedAt ? new Date(record.creditedAt) : null,
        new Date(record.createdAt),
        new Date(record.expiresAt),
      ]
    );
  }

  async getSession(sessionId: string): Promise<QrSessionRecord | null> {
    const res = await this.pool.query(
      `SELECT
        session_id, uid, email, mode, external_order_id,
        payable_amount_paise, amount_paise, bonus_rate, bonus_paise, total_credit_paise,
        currency, status, payment_ref, credited_at, created_at, expires_at
      FROM payment_sessions
      WHERE session_id = $1
      LIMIT 1`,
      [sessionId]
    );
    return res.rows[0] ? mapSessionRow(res.rows[0]) : null;
  }

  async findSessionByExternalOrderId(externalOrderId: string): Promise<QrSessionRecord | null> {
    const res = await this.pool.query(
      `SELECT
        session_id, uid, email, mode, external_order_id,
        payable_amount_paise, amount_paise, bonus_rate, bonus_paise, total_credit_paise,
        currency, status, payment_ref, credited_at, created_at, expires_at
      FROM payment_sessions
      WHERE external_order_id = $1
      LIMIT 1`,
      [externalOrderId]
    );
    return res.rows[0] ? mapSessionRow(res.rows[0]) : null;
  }

  async markSessionExpired(sessionId: string): Promise<void> {
    await this.pool.query(
      `UPDATE payment_sessions
       SET status = 'expired'
       WHERE session_id = $1 AND status = 'pending'`,
      [sessionId]
    );
  }

  async applyServerVerifiedCreditAtomic(input: AtomicCreditInput): Promise<AtomicCreditResult> {
    if (input.currency !== 'INR') {
      return { outcome: 'mismatch', reason: 'currency_mismatch' };
    }
    const cleanRef = input.transactionReference.trim();
    if (!cleanRef || cleanRef.length < 2) {
      return { outcome: 'mismatch', reason: 'missing_transaction_reference' };
    }

    const client = await this.pool.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;

      const sessionRes = await client.query(
        `SELECT
          session_id, uid, email, mode, external_order_id,
          payable_amount_paise, amount_paise, bonus_rate, bonus_paise, total_credit_paise,
          currency, status, payment_ref, credited_at, created_at, expires_at
        FROM payment_sessions
        WHERE session_id = $1
        FOR UPDATE`,
        [input.sessionId]
      );
      if (!sessionRes.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        return { outcome: 'not_found', reason: 'session_missing' };
      }

      const session = mapSessionRow(sessionRes.rows[0]);
      if (session.externalOrderId && session.externalOrderId !== input.gatewayOrderId) {
        await client.query('ROLLBACK');
        inTx = false;
        return { outcome: 'mismatch', reason: 'order_id_mismatch' };
      }
      if (session.payableAmountPaise !== input.verifiedAmountPaise) {
        await client.query('ROLLBACK');
        inTx = false;
        return { outcome: 'mismatch', reason: 'amount_mismatch' };
      }

      if (session.status === 'paid') {
        const acctRes = await client.query(
          `SELECT balance_paise FROM wallet_accounts WHERE uid = $1 LIMIT 1`,
          [session.uid]
        );
        await client.query('COMMIT');
        inTx = false;
        return {
          outcome: 'duplicate',
          session,
          balancePaise: acctRes.rows[0] ? parseBigIntPaise(acctRes.rows[0].balance_paise) : 0,
        };
      }

      const orderKeyHash = hashIdempotencyKey('fg:order', input.gatewayOrderId);
      const refKeyHash = hashIdempotencyKey('fg:ref', cleanRef);

      const orderLock = await client.query(
        `INSERT INTO idempotency_keys (key_hash, key_type, session_id)
         VALUES ($1, 'gateway_order', $2)
         ON CONFLICT (key_hash) DO NOTHING
         RETURNING key_hash`,
        [orderKeyHash, session.sessionId]
      );
      const refLock = await client.query(
        `INSERT INTO idempotency_keys (key_hash, key_type, session_id)
         VALUES ($1, 'transaction_ref', $2)
         ON CONFLICT (key_hash) DO NOTHING
         RETURNING key_hash`,
        [refKeyHash, session.sessionId]
      );

      if (!orderLock.rows[0] || !refLock.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        const acctRes = await this.pool.query(
          `SELECT balance_paise FROM wallet_accounts WHERE uid = $1 LIMIT 1`,
          [session.uid]
        );
        return {
          outcome: 'duplicate',
          session,
          balancePaise: acctRes.rows[0] ? parseBigIntPaise(acctRes.rows[0].balance_paise) : 0,
        };
      }

      await client.query(
        `INSERT INTO wallet_accounts (uid, currency, balance_paise)
         VALUES ($1, 'INR', 0)
         ON CONFLICT (uid) DO NOTHING`,
        [session.uid]
      );
      await client.query(
        `SELECT balance_paise FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
        [session.uid]
      );

      const transactionId = `TXN_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      const nowIso = new Date().toISOString();
      const ledgerRes = await client.query(
        `INSERT INTO wallet_ledger (
          transaction_id,
          uid,
          provider,
          session_id,
          gateway_order_id,
          transaction_reference,
          expected_amount_paise,
          verified_amount_paise,
          currency,
          bonus_paise,
          total_credit_paise,
          source,
          status,
          created_at,
          verified_at
        ) VALUES (
          $1, $2, 'famgateway', $3, $4, $5, $6, $7, 'INR', $8, $9, $10, 'completed', $11, $12
        )
        RETURNING
          transaction_id, uid, provider, session_id, gateway_order_id, transaction_reference,
          expected_amount_paise, verified_amount_paise, currency, bonus_paise, total_credit_paise,
          source, status, created_at, verified_at`,
        [
          transactionId,
          session.uid,
          session.sessionId,
          input.gatewayOrderId,
          cleanRef,
          session.payableAmountPaise,
          input.verifiedAmountPaise,
          session.bonusPaise,
          session.totalCreditPaise,
          input.source,
          new Date(session.createdAt),
          new Date(nowIso),
        ]
      );

      const updSessionRes = await client.query(
        `UPDATE payment_sessions
         SET status = 'paid', payment_ref = $2, credited_at = $3
         WHERE session_id = $1 AND status <> 'paid'
         RETURNING
           session_id, uid, email, mode, external_order_id,
           payable_amount_paise, amount_paise, bonus_rate, bonus_paise, total_credit_paise,
           currency, status, payment_ref, credited_at, created_at, expires_at`,
        [session.sessionId, cleanRef, new Date(nowIso)]
      );
      if (!updSessionRes.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        return { outcome: 'duplicate', session };
      }

      const acctUpdateRes = await client.query(
        `UPDATE wallet_accounts
         SET balance_paise = balance_paise + $2, updated_at = $3
         WHERE uid = $1
         RETURNING balance_paise`,
        [session.uid, session.totalCreditPaise, new Date(nowIso)]
      );
      const nextBalancePaise = parseBigIntPaise(acctUpdateRes.rows[0]?.balance_paise);

      await client.query('COMMIT');
      inTx = false;

      return {
        outcome: 'credited',
        session: mapSessionRow(updSessionRes.rows[0]),
        ledgerEntry: mapLedgerRow(ledgerRes.rows[0]),
        balancePaise: nextBalancePaise,
      };
    } catch (err) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      if (isUniqueViolation(err)) {
        return { outcome: 'duplicate', reason: 'unique_constraint_conflict' };
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getWalletSummary(uid: string): Promise<WalletSummary> {
    const [acctRes, ledgerRes] = await Promise.all([
      this.pool.query(
        `SELECT balance_paise, spent_paise, total_orders FROM wallet_accounts WHERE uid = $1 LIMIT 1`,
        [uid]
      ),
      this.pool.query(
        `SELECT
          transaction_id, uid, provider, session_id, gateway_order_id, transaction_reference,
          expected_amount_paise, verified_amount_paise, currency, bonus_paise, total_credit_paise,
          source, status, created_at, verified_at
        FROM wallet_ledger
        WHERE uid = $1
        ORDER BY verified_at DESC
        LIMIT 100`,
        [uid]
      ),
    ]);

    const acctRow = acctRes.rows[0];
    const balancePaise = acctRow ? parseBigIntPaise(acctRow.balance_paise) : 0;
    const spentPaise = acctRow && acctRow.spent_paise != null ? parseBigIntPaise(acctRow.spent_paise) : 0;
    const totalOrders = acctRow ? parseNonNegInt(acctRow.total_orders) : 0;
    const ledger = ledgerRes.rows.map(mapLedgerRow);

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
        'Wallet balance, orders, and ledger history are stored durably in Neon PostgreSQL using atomic transactions.',
    };
  }

  async syncUserApiKey(uid: string, apiKey: string): Promise<void> {
    const clean = apiKey.trim();
    if (!clean || clean.length < 16 || clean.length > 128) return;
    const keyHash = hashApiKey(clean);
    await this.pool.query(
      `INSERT INTO wallet_accounts (uid, currency, balance_paise, api_key_hash)
       VALUES ($1, 'INR', 0, $2)
       ON CONFLICT (uid) DO UPDATE
       SET api_key_hash = EXCLUDED.api_key_hash, updated_at = NOW()`,
      [uid, keyHash]
    );
  }

  async findUidByApiKey(apiKey: string): Promise<string | null> {
    const clean = apiKey.trim();
    if (!clean || clean.length > 128) return null;
    const keyHash = hashApiKey(clean);
    const res = await this.pool.query(
      `SELECT uid FROM wallet_accounts WHERE api_key_hash = $1 LIMIT 1`,
      [keyHash]
    );
    return res.rows[0]?.uid ? String(res.rows[0].uid) : null;
  }

  async listOrders(uid: string): Promise<SmmOrder[]> {
    const res = await this.pool.query(
      `SELECT ${ORDER_SELECT_COLUMNS}
      FROM smm_orders
      WHERE uid = $1
      ORDER BY order_id DESC
      LIMIT 200`,
      [uid]
    );
    return res.rows.map(mapOrderRow);
  }

  async placeOrdersAtomic(uid: string, items: ServerOrderItemInput[]): Promise<AtomicOrderPlaceResult> {
    if (items.length === 0) {
      return { outcome: 'invalid', orders: [], balancePaise: 0, spentPaise: 0, totalOrders: 0, reason: 'no_items' };
    }
    const totalChargePaise = items.reduce((acc, item) => acc + item.chargePaise, 0);
    if (!Number.isSafeInteger(totalChargePaise) || totalChargePaise <= 0) {
      return { outcome: 'invalid', orders: [], balancePaise: 0, spentPaise: 0, totalOrders: 0, reason: 'invalid_charge' };
    }

    const client = await this.pool.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;

      await client.query(
        `INSERT INTO wallet_accounts (uid, currency, balance_paise)
         VALUES ($1, 'INR', 0)
         ON CONFLICT (uid) DO NOTHING`,
        [uid]
      );

      const acctRes = await client.query(
        `SELECT balance_paise, spent_paise, total_orders FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
        [uid]
      );
      const currentBalance = acctRes.rows[0] ? parseBigIntPaise(acctRes.rows[0].balance_paise) : 0;
      const currentSpent = acctRes.rows[0]?.spent_paise != null ? parseBigIntPaise(acctRes.rows[0].spent_paise) : 0;
      const currentTotalOrders = acctRes.rows[0] ? parseNonNegInt(acctRes.rows[0].total_orders) : 0;

      if (currentBalance < totalChargePaise) {
        await client.query('ROLLBACK');
        inTx = false;
        return {
          outcome: 'insufficient_balance',
          orders: [],
          balancePaise: currentBalance,
          spentPaise: currentSpent,
          totalOrders: currentTotalOrders,
        };
      }

      const now = new Date();
      const updAcct = await client.query(
        `UPDATE wallet_accounts
         SET balance_paise = balance_paise - $2,
             spent_paise = spent_paise + $2,
             total_orders = total_orders + $3,
             updated_at = $4
         WHERE uid = $1 AND balance_paise >= $2
         RETURNING balance_paise, spent_paise, total_orders`,
        [uid, totalChargePaise, items.length, now]
      );
      if (!updAcct.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        return {
          outcome: 'insufficient_balance',
          orders: [],
          balancePaise: currentBalance,
          spentPaise: currentSpent,
          totalOrders: currentTotalOrders,
        };
      }

      const nextBalancePaise = parseBigIntPaise(updAcct.rows[0].balance_paise);
      const nextSpentPaise = parseBigIntPaise(updAcct.rows[0].spent_paise);
      const nextTotalOrders = parseNonNegInt(updAcct.rows[0].total_orders);

      const createdOrders: SmmOrder[] = [];
      for (const item of items) {
        const providerName = item.providerServiceId ? 'luvsmm' : 'manual';
        const costPaise = Math.max(0, item.providerCostPaise ?? 0);
        const profitPaise = item.chargePaise - costPaise;
        const orderInsert = await client.query(
          `INSERT INTO smm_orders (
            uid, service_id, service_name, platform, target_link,
            quantity, charge_paise, start_count, remains, status,
            drip_runs, drip_interval_minutes, refill_requested, refill_allowed, cancel_allowed,
            provider_name, provider_service_id, dispatch_status, provider_cost_paise, profit_paise,
            created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, 0, $6, 'Pending', $8, $9, FALSE, $10, $11,
            $12, $13, 'pending_dispatch', $14, $15, $16, $16
          )
          RETURNING ${ORDER_SELECT_COLUMNS}`,
          [
            uid,
            item.serviceId,
            item.serviceName,
            item.platform,
            item.link,
            item.quantity,
            item.chargePaise,
            item.dripRuns ?? null,
            item.dripIntervalMinutes ?? null,
            item.refillAllowed,
            item.cancelAllowed,
            providerName,
            item.providerServiceId ?? null,
            costPaise,
            profitPaise,
            now,
          ]
        );
        const mapped = mapOrderRow(orderInsert.rows[0]);
        createdOrders.push(mapped);
      }

      const txId = `ORD_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      const firstId = createdOrders[0]?.id ?? 0;
      const desc =
        createdOrders.length === 1
          ? `Order #${firstId} (${items[0].serviceName})`
          : `Mass batch (${createdOrders.length} orders starting #${firstId})`;
      await client.query(
        `INSERT INTO wallet_transactions (
          tx_id, uid, tx_type, delta_paise, balance_after_paise, reference_id, description, created_at
        ) VALUES ($1, $2, 'order_debit', $3, $4, $5, $6, $7)`,
        [txId, uid, -totalChargePaise, nextBalancePaise, String(firstId), desc.slice(0, 200), now]
      );

      await client.query('COMMIT');
      inTx = false;

      return {
        outcome: 'placed',
        orders: createdOrders,
        balancePaise: nextBalancePaise,
        spentPaise: nextSpentPaise,
        totalOrders: nextTotalOrders,
      };
    } catch (err) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async cancelOrderAtomic(uid: string, orderId: number): Promise<AtomicOrderCancelResult> {
    const client = await this.pool.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;

      const orderRes = await client.query(
        `SELECT ${ORDER_SELECT_COLUMNS}
        FROM smm_orders
        WHERE order_id = $1 AND uid = $2
        FOR UPDATE`,
        [orderId, uid]
      );
      if (!orderRes.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        return { outcome: 'not_found', refundedPaise: 0 };
      }

      const row = orderRes.rows[0];
      const existing = mapOrderRow(row);
      if (existing.status === 'Cancelled') {
        await client.query('COMMIT');
        inTx = false;
        return { outcome: 'already_cancelled', order: existing, refundedPaise: 0 };
      }
      if (!existing.cancelAllowed || existing.status === 'Completed' || existing.status === 'Partial') {
        await client.query('ROLLBACK');
        inTx = false;
        return { outcome: 'not_cancellable', order: existing, refundedPaise: 0 };
      }

      const refundPaise = parseBigIntPaise(row.charge_paise);
      const now = new Date();

      await client.query(
        `SELECT balance_paise FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
        [uid]
      );

      const updOrder = await client.query(
        `UPDATE smm_orders
         SET status = 'Cancelled', cancel_allowed = FALSE, remains = 0,
             provider_cost_paise = 0, profit_paise = 0, updated_at = $3
         WHERE order_id = $1 AND uid = $2 AND status <> 'Cancelled'
         RETURNING ${ORDER_SELECT_COLUMNS}`,
        [orderId, uid, now]
      );
      if (!updOrder.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        return { outcome: 'already_cancelled', order: existing, refundedPaise: 0 };
      }

      const updAcct = await client.query(
        `UPDATE wallet_accounts
         SET balance_paise = balance_paise + $2,
             spent_paise = GREATEST(0, spent_paise - $2),
             updated_at = $3
         WHERE uid = $1
         RETURNING balance_paise`,
        [uid, refundPaise, now]
      );
      const nextBalancePaise = parseBigIntPaise(updAcct.rows[0]?.balance_paise);

      const txId = `RFD_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      await client.query(
        `INSERT INTO wallet_transactions (
          tx_id, uid, tx_type, delta_paise, balance_after_paise, reference_id, description, created_at
        ) VALUES ($1, $2, 'order_refund', $3, $4, $5, $6, $7)`,
        [txId, uid, refundPaise, nextBalancePaise, String(orderId), `Refund for cancelled order #${orderId}`, now]
      );

      await client.query('COMMIT');
      inTx = false;

      return {
        outcome: 'cancelled',
        order: mapOrderRow(updOrder.rows[0]),
        refundedPaise: refundPaise,
        balancePaise: nextBalancePaise,
      };
    } catch (err) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async requestOrderRefill(uid: string, orderId: number): Promise<SmmOrder | null> {
    const res = await this.pool.query(
      `UPDATE smm_orders
       SET refill_requested = TRUE,
           status = CASE WHEN status = 'Partial' THEN 'In Progress' ELSE status END,
           updated_at = NOW()
       WHERE order_id = $1 AND uid = $2 AND refill_allowed = TRUE AND status <> 'Cancelled'
       RETURNING ${ORDER_SELECT_COLUMNS}`,
      [orderId, uid]
    );
    return res.rows[0] ? mapOrderRow(res.rows[0]) : null;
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
    const now = new Date();
    const res = await this.pool.query(
      `UPDATE smm_orders
       SET dispatch_status = $2,
           provider_name = COALESCE($3, provider_name),
           provider_service_id = COALESCE($4, provider_service_id),
           provider_order_id = COALESCE($5, provider_order_id),
           provider_cost_paise = COALESCE($6, provider_cost_paise),
           profit_paise = charge_paise - COALESCE($6, provider_cost_paise),
           failure_reason = $7,
           status = CASE WHEN $2 = 'dispatched' AND status = 'Pending' THEN 'In Progress' ELSE status END,
           last_synced_at = $8,
           updated_at = $8
       WHERE order_id = $1
       RETURNING ${ORDER_SELECT_COLUMNS}`,
      [
        input.orderId,
        input.dispatchStatus,
        input.providerName ?? null,
        input.providerServiceId ?? null,
        input.providerOrderId ?? null,
        input.providerCostPaise ?? null,
        input.failureReason ? input.failureReason.slice(0, 240) : null,
        now,
      ]
    );
    return res.rows[0] ? mapOrderRow(res.rows[0]) : null;
  }

  async refundFailedDispatchAtomic(
    orderId: number,
    reason: string
  ): Promise<{ order: SmmOrder; refundedPaise: number } | null> {
    const cleanReason = reason.trim().slice(0, 240) || 'Provider rejected order';
    const client = await this.pool.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;

      const orderRes = await client.query(
        `SELECT ${ORDER_SELECT_COLUMNS}
         FROM smm_orders
         WHERE order_id = $1
         FOR UPDATE`,
        [orderId]
      );
      if (!orderRes.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        return null;
      }

      const existing = mapOrderRow(orderRes.rows[0]);
      if (existing.status === 'Cancelled') {
        await client.query('COMMIT');
        inTx = false;
        return { order: existing, refundedPaise: 0 };
      }

      const uid = String(orderRes.rows[0].uid);
      const refundPaise = parseBigIntPaise(orderRes.rows[0].charge_paise);
      const now = new Date();

      await client.query(
        `SELECT balance_paise FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
        [uid]
      );

      const updOrder = await client.query(
        `UPDATE smm_orders
         SET status = 'Cancelled',
             dispatch_status = 'dispatch_failed',
             cancel_allowed = FALSE,
             remains = 0,
             provider_cost_paise = 0,
             profit_paise = 0,
             failure_reason = $2,
             last_synced_at = $3,
             updated_at = $3
         WHERE order_id = $1 AND status <> 'Cancelled'
         RETURNING ${ORDER_SELECT_COLUMNS}`,
        [orderId, cleanReason, now]
      );
      if (!updOrder.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        return { order: existing, refundedPaise: 0 };
      }

      const updAcct = await client.query(
        `UPDATE wallet_accounts
         SET balance_paise = balance_paise + $2,
             spent_paise = GREATEST(0, spent_paise - $2),
             updated_at = $3
         WHERE uid = $1
         RETURNING balance_paise`,
        [uid, refundPaise, now]
      );
      const nextBalancePaise = parseBigIntPaise(updAcct.rows[0]?.balance_paise);

      const txId = `PFR_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      await client.query(
        `INSERT INTO wallet_transactions (
          tx_id, uid, tx_type, delta_paise, balance_after_paise, reference_id, description, created_at
        ) VALUES ($1, $2, 'provider_failure_refund', $3, $4, $5, $6, $7)`,
        [
          txId,
          uid,
          refundPaise,
          nextBalancePaise,
          String(orderId),
          `Auto-refund for failed dispatch #${orderId}: ${cleanReason}`.slice(0, 200),
          now,
        ]
      );

      const msg = `Order #${orderId} could not be fulfilled (${cleanReason}). ₹${(refundPaise / 100).toFixed(2)} was refunded to your wallet.`;
      await client.query(
        `INSERT INTO order_notifications (uid, order_id, kind, message, is_read, created_at)
         VALUES ($1, $2, 'dispatch_failed_refunded', $3, FALSE, $4)`,
        [uid, orderId, msg.slice(0, 500), now]
      );

      await client.query('COMMIT');
      inTx = false;
      return { order: mapOrderRow(updOrder.rows[0]), refundedPaise: refundPaise };
    } catch (err) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async syncOrderStatusFromProviderAtomic(input: {
    orderId: number;
    status: OrderStatus;
    startCount: number;
    remains: number;
    providerChargePaise: number | null;
  }): Promise<{ order: SmmOrder; refundedPaise: number } | null> {
    const client = await this.pool.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;

      const orderRes = await client.query(
        `SELECT ${ORDER_SELECT_COLUMNS}
         FROM smm_orders
         WHERE order_id = $1
         FOR UPDATE`,
        [input.orderId]
      );
      if (!orderRes.rows[0]) {
        await client.query('ROLLBACK');
        inTx = false;
        return null;
      }

      const row = orderRes.rows[0];
      const existing = mapOrderRow(row);
      const now = new Date();

      if (existing.status === 'Cancelled') {
        const synced = await client.query(
          `UPDATE smm_orders SET last_synced_at = $2, updated_at = $2 WHERE order_id = $1 RETURNING ${ORDER_SELECT_COLUMNS}`,
          [input.orderId, now]
        );
        await client.query('COMMIT');
        inTx = false;
        return { order: mapOrderRow(synced.rows[0] ?? row), refundedPaise: 0 };
      }

      const uid = String(row.uid);
      const chargePaise = parseBigIntPaise(row.charge_paise);
      const existingCostPaise = row.provider_cost_paise != null ? parseBigIntPaise(row.provider_cost_paise) : 0;
      const clampedRemains = Math.max(0, Math.min(existing.quantity, Math.floor(input.remains)));
      let refundedPaise = 0;

      if (input.status === 'Cancelled') {
        refundedPaise = chargePaise;
        await client.query(`SELECT balance_paise FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [uid]);
        const updAcct = await client.query(
          `UPDATE wallet_accounts
           SET balance_paise = balance_paise + $2,
               spent_paise = GREATEST(0, spent_paise - $2),
               updated_at = $3
           WHERE uid = $1
           RETURNING balance_paise`,
          [uid, refundedPaise, now]
        );
        const nextBalance = parseBigIntPaise(updAcct.rows[0]?.balance_paise);
        const txId = `PSR_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
        await client.query(
          `INSERT INTO wallet_transactions (
            tx_id, uid, tx_type, delta_paise, balance_after_paise, reference_id, description, created_at
          ) VALUES ($1, $2, 'provider_failure_refund', $3, $4, $5, $6, $7)`,
          [txId, uid, refundedPaise, nextBalance, String(input.orderId), `Upstream cancelled order #${input.orderId}`, now]
        );
        await client.query(
          `INSERT INTO order_notifications (uid, order_id, kind, message, is_read, created_at)
           VALUES ($1, $2, 'dispatch_failed_refunded', $3, FALSE, $4)`,
          [
            uid,
            input.orderId,
            `Order #${input.orderId} was cancelled upstream. ₹${(refundedPaise / 100).toFixed(2)} has been refunded to your wallet.`,
            now,
          ]
        );
        const updOrder = await client.query(
          `UPDATE smm_orders
           SET status = 'Cancelled', dispatch_status = 'synced', remains = 0, cancel_allowed = FALSE,
               provider_cost_paise = 0, profit_paise = 0, last_synced_at = $2, updated_at = $2
           WHERE order_id = $1
           RETURNING ${ORDER_SELECT_COLUMNS}`,
          [input.orderId, now]
        );
        await client.query('COMMIT');
        inTx = false;
        return { order: mapOrderRow(updOrder.rows[0]), refundedPaise };
      }

      if (input.status === 'Partial' && existing.status !== 'Partial' && clampedRemains > 0) {
        refundedPaise = Math.min(chargePaise, Math.round((chargePaise * clampedRemains) / existing.quantity));
        const nextCostPaise = input.providerChargePaise !== null ? input.providerChargePaise : existingCostPaise;
        const netCharge = chargePaise - refundedPaise;
        const nextProfitPaise = netCharge - nextCostPaise;

        if (refundedPaise > 0) {
          await client.query(`SELECT balance_paise FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [uid]);
          const updAcct = await client.query(
            `UPDATE wallet_accounts
             SET balance_paise = balance_paise + $2,
                 spent_paise = GREATEST(0, spent_paise - $2),
                 updated_at = $3
             WHERE uid = $1
             RETURNING balance_paise`,
            [uid, refundedPaise, now]
          );
          const nextBalance = parseBigIntPaise(updAcct.rows[0]?.balance_paise);
          const txId = `PRT_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
          await client.query(
            `INSERT INTO wallet_transactions (
              tx_id, uid, tx_type, delta_paise, balance_after_paise, reference_id, description, created_at
            ) VALUES ($1, $2, 'order_refund', $3, $4, $5, $6, $7)`,
            [
              txId,
              uid,
              refundedPaise,
              nextBalance,
              String(input.orderId),
              `Partial refund for order #${input.orderId} (${clampedRemains} remaining)`,
              now,
            ]
          );
          await client.query(
            `INSERT INTO order_notifications (uid, order_id, kind, message, is_read, created_at)
             VALUES ($1, $2, 'partial_refunded', $3, FALSE, $4)`,
            [
              uid,
              input.orderId,
              `Order #${input.orderId} finished partially (${clampedRemains} remaining). ₹${(refundedPaise / 100).toFixed(2)} was refunded to your wallet.`,
              now,
            ]
          );
        }

        const updOrder = await client.query(
          `UPDATE smm_orders
           SET status = 'Partial', dispatch_status = 'synced', start_count = $2, remains = $3,
               cancel_allowed = FALSE, provider_cost_paise = $4, profit_paise = $5,
               last_synced_at = $6, updated_at = $6
           WHERE order_id = $1
           RETURNING ${ORDER_SELECT_COLUMNS}`,
          [input.orderId, input.startCount, clampedRemains, nextCostPaise, nextProfitPaise, now]
        );
        await client.query('COMMIT');
        inTx = false;
        return { order: mapOrderRow(updOrder.rows[0]), refundedPaise };
      }

      const nextRemains = input.status === 'Completed' ? 0 : clampedRemains;
      const nextCancelAllowed = input.status === 'Completed' ? false : existing.cancelAllowed;
      const nextCostPaise = input.providerChargePaise !== null ? input.providerChargePaise : existingCostPaise;
      const nextProfitPaise = chargePaise - nextCostPaise;

      if (input.status === 'Completed' && existing.status !== 'Completed') {
        await client.query(
          `INSERT INTO order_notifications (uid, order_id, kind, message, is_read, created_at)
           VALUES ($1, $2, 'order_completed', $3, FALSE, $4)`,
          [uid, input.orderId, `Order #${input.orderId} (${existing.serviceName}) completed successfully.`, now]
        );
      }

      const updOrder = await client.query(
        `UPDATE smm_orders
         SET status = $2, dispatch_status = 'synced', start_count = $3, remains = $4,
             cancel_allowed = $5, provider_cost_paise = $6, profit_paise = $7,
             last_synced_at = $8, updated_at = $8
         WHERE order_id = $1
         RETURNING ${ORDER_SELECT_COLUMNS}`,
        [input.orderId, input.status, input.startCount, nextRemains, nextCancelAllowed, nextCostPaise, nextProfitPaise, now]
      );
      await client.query('COMMIT');
      inTx = false;
      return { order: mapOrderRow(updOrder.rows[0]), refundedPaise: 0 };
    } catch (err) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async listNotifications(uid: string): Promise<OrderNotification[]> {
    const res = await this.pool.query(
      `SELECT notification_id, uid, order_id, kind, message, is_read, created_at
       FROM order_notifications
       WHERE uid = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [uid]
    );
    return res.rows.map(mapNotificationRow);
  }

  async markNotificationsRead(uid: string, notificationIds?: number[]): Promise<void> {
    if (notificationIds && notificationIds.length > 0) {
      const cleanIds = notificationIds.filter((id) => Number.isSafeInteger(id) && id > 0);
      if (cleanIds.length === 0) return;
      await this.pool.query(
        `UPDATE order_notifications
         SET is_read = TRUE
         WHERE uid = $1 AND notification_id = ANY($2::bigint[])`,
        [uid, cleanIds]
      );
      return;
    }
    await this.pool.query(
      `UPDATE order_notifications
       SET is_read = TRUE
       WHERE uid = $1 AND is_read = FALSE`,
      [uid]
    );
  }

  private async ensureCatalogSeeded(): Promise<void> {
    const countRes = await this.pool.query(`SELECT COUNT(*)::int AS cnt FROM service_catalog`);
    const count = Number(countRes.rows[0]?.cnt ?? 0);
    if (count > 0) return;
    for (const svc of SMM_SERVICES) {
      const providerRatePaise = Math.round((svc.providerRatePer1kInr ?? svc.ratePer1kInr) * 100);
      const customerRatePaise = Math.round(svc.ratePer1kInr * 100);
      await this.pool.query(
        `INSERT INTO service_catalog (
          service_id, provider_service_id, platform, category, name,
          service_type, service_kind, provider_rate_per_1k_paise, customer_rate_per_1k_paise, markup_percent,
          min_qty, max_qty, avg_time, start_time, speed,
          refill_allowed, refill_label, cancel_allowed, drop_rate, description, is_active, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10,
          $11, $12, $13, $14, $15,
          $16, $17, $18, $19, $20, $21, NOW()
        )
        ON CONFLICT (service_id) DO NOTHING`,
        [
          svc.id,
          svc.providerServiceId ?? null,
          svc.platform,
          svc.category,
          svc.name,
          svc.type,
          svc.serviceKind ?? 'legacy_restricted',
          providerRatePaise,
          customerRatePaise,
          svc.markupPercent ?? 25,
          svc.min,
          svc.max,
          svc.avgTime,
          svc.startTime,
          svc.speed,
          svc.refill,
          svc.refillLabel,
          svc.cancel,
          svc.dropRate,
          svc.description,
          Boolean(svc.isActive),
        ]
      );
    }
  }

  async listCatalogServices(options?: { activeOnly?: boolean }): Promise<SmmService[]> {
    await this.ensureCatalogSeeded();
    const res = options?.activeOnly
      ? await this.pool.query(
          `SELECT * FROM service_catalog
           WHERE is_active = TRUE AND service_kind IN ('ad_campaign', 'traffic')
           ORDER BY service_id ASC`
        )
      : await this.pool.query(`SELECT * FROM service_catalog ORDER BY service_id ASC`);
    return res.rows.map(mapCatalogRow);
  }

  async getCatalogService(serviceId: number): Promise<SmmService | null> {
    await this.ensureCatalogSeeded();
    const res = await this.pool.query(
      `SELECT * FROM service_catalog WHERE service_id = $1 LIMIT 1`,
      [serviceId]
    );
    return res.rows[0] ? mapCatalogRow(res.rows[0]) : null;
  }

  async upsertCatalogService(input: CatalogUpsertInput): Promise<SmmService> {
    await this.ensureCatalogSeeded();
    const providerRatePaise = Math.max(0, Math.round(input.providerRatePer1kInr * 100));
    const customerRatePaise = Math.max(0, Math.round(input.ratePer1kInr * 100));
    const res = await this.pool.query(
      `INSERT INTO service_catalog (
        service_id, provider_service_id, platform, category, name,
        service_type, service_kind, provider_rate_per_1k_paise, customer_rate_per_1k_paise, markup_percent,
        min_qty, max_qty, avg_time, start_time, speed,
        refill_allowed, refill_label, cancel_allowed, drop_rate, description, is_active, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15,
        $16, $17, $18, $19, $20, $21, NOW()
      )
      ON CONFLICT (service_id) DO UPDATE SET
        provider_service_id = EXCLUDED.provider_service_id,
        platform = EXCLUDED.platform,
        category = EXCLUDED.category,
        name = EXCLUDED.name,
        service_type = EXCLUDED.service_type,
        service_kind = EXCLUDED.service_kind,
        provider_rate_per_1k_paise = EXCLUDED.provider_rate_per_1k_paise,
        customer_rate_per_1k_paise = EXCLUDED.customer_rate_per_1k_paise,
        markup_percent = EXCLUDED.markup_percent,
        min_qty = EXCLUDED.min_qty,
        max_qty = EXCLUDED.max_qty,
        avg_time = EXCLUDED.avg_time,
        start_time = EXCLUDED.start_time,
        speed = EXCLUDED.speed,
        refill_allowed = EXCLUDED.refill_allowed,
        refill_label = EXCLUDED.refill_label,
        cancel_allowed = EXCLUDED.cancel_allowed,
        drop_rate = EXCLUDED.drop_rate,
        description = EXCLUDED.description,
        is_active = EXCLUDED.is_active,
        updated_at = NOW()
      RETURNING *`,
      [
        input.serviceId,
        input.providerServiceId,
        input.platform,
        input.category,
        input.name,
        input.type,
        input.serviceKind,
        providerRatePaise,
        customerRatePaise,
        input.markupPercent,
        input.min,
        input.max,
        input.avgTime,
        input.startTime,
        input.speed,
        input.refill,
        input.refillLabel,
        input.cancel,
        input.dropRate,
        input.description,
        input.isActive,
      ]
    );
    return mapCatalogRow(res.rows[0]);
  }

  async listTickets(uid: string): Promise<SupportTicket[]> {
    const res = await this.pool.query(
      `SELECT ticket_id, uid, subject, category, order_id, status, messages_json, updated_at
       FROM support_tickets
       WHERE uid = $1
       ORDER BY updated_at DESC
       LIMIT 100`,
      [uid]
    );
    return res.rows.map(mapTicketRow);
  }

  async createTicket(
    uid: string,
    input: { subject: string; category: SupportTicket['category']; orderId?: string; message: string }
  ): Promise<SupportTicket> {
    await this.pool.query(
      `INSERT INTO wallet_accounts (uid, currency, balance_paise)
       VALUES ($1, 'INR', 0)
       ON CONFLICT (uid) DO NOTHING`,
      [uid]
    );
    const now = new Date();
    const msgTime = now.toISOString().slice(0, 16).replace('T', ' ');
    const messages = [{ sender: 'user', text: input.message.trim(), time: msgTime }];
    const res = await this.pool.query(
      `INSERT INTO support_tickets (uid, subject, category, order_id, status, messages_json, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'Open', $5::jsonb, $6, $6)
       RETURNING ticket_id, uid, subject, category, order_id, status, messages_json, updated_at`,
      [uid, input.subject.trim(), input.category, input.orderId?.trim() || null, JSON.stringify(messages), now]
    );
    return mapTicketRow(res.rows[0]);
  }

  async replyTicket(uid: string, ticketId: number, text: string): Promise<SupportTicket | null> {
    const now = new Date();
    const msgTime = now.toISOString().slice(0, 16).replace('T', ' ');
    const msgObj = [{ sender: 'user', text: text.trim(), time: msgTime }];
    const res = await this.pool.query(
      `UPDATE support_tickets
       SET status = 'Open',
           updated_at = $3,
           messages_json = messages_json || $4::jsonb
       WHERE ticket_id = $1 AND uid = $2
       RETURNING ticket_id, uid, subject, category, order_id, status, messages_json, updated_at`,
      [ticketId, uid, now, JSON.stringify(msgObj)]
    );
    return res.rows[0] ? mapTicketRow(res.rows[0]) : null;
  }

  async listChildPanels(uid: string): Promise<ChildPanelOrder[]> {
    const res = await this.pool.query(
      `SELECT panel_id, uid, domain, currency, admin_username, monthly_price_paise, status, created_at
       FROM child_panels
       WHERE uid = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [uid]
    );
    return res.rows.map(mapChildPanelRow);
  }

  async createChildPanelAtomic(
    uid: string,
    input: { domain: string; currency: CurrencyCode; adminUsername: string; monthlyPricePaise: number }
  ): Promise<AtomicChildPanelResult> {
    const domain = input.domain.trim().toLowerCase();
    const client = await this.pool.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;

      await client.query(
        `INSERT INTO wallet_accounts (uid, currency, balance_paise)
         VALUES ($1, 'INR', 0)
         ON CONFLICT (uid) DO NOTHING`,
        [uid]
      );
      const acctRes = await client.query(
        `SELECT balance_paise FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
        [uid]
      );
      const balance = acctRes.rows[0] ? parseBigIntPaise(acctRes.rows[0].balance_paise) : 0;
      if (balance < input.monthlyPricePaise) {
        await client.query('ROLLBACK');
        inTx = false;
        return { outcome: 'insufficient_balance', balancePaise: balance };
      }

      const panelId = `CP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const now = new Date();
      const panelRes = await client.query(
        `INSERT INTO child_panels (
          panel_id, uid, domain, currency, admin_username, monthly_price_paise, status, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 'Deploying', $7)
        RETURNING panel_id, uid, domain, currency, admin_username, monthly_price_paise, status, created_at`,
        [panelId, uid, domain, input.currency, input.adminUsername.trim(), input.monthlyPricePaise, now]
      );

      const updAcct = await client.query(
        `UPDATE wallet_accounts
         SET balance_paise = balance_paise - $2,
             spent_paise = spent_paise + $2,
             updated_at = $3
         WHERE uid = $1 AND balance_paise >= $2
         RETURNING balance_paise`,
        [uid, input.monthlyPricePaise, now]
      );
      const nextBalance = parseBigIntPaise(updAcct.rows[0]?.balance_paise);

      const txId = `CPN_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      await client.query(
        `INSERT INTO wallet_transactions (
          tx_id, uid, tx_type, delta_paise, balance_after_paise, reference_id, description, created_at
        ) VALUES ($1, $2, 'child_panel_debit', $3, $4, $5, $6, $7)`,
        [txId, uid, -input.monthlyPricePaise, nextBalance, panelId, `Child panel ${domain}`, now]
      );

      await client.query('COMMIT');
      inTx = false;
      return {
        outcome: 'created',
        panel: mapChildPanelRow(panelRes.rows[0]),
        balancePaise: nextBalance,
      };
    } catch (err) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      if (isUniqueViolation(err)) {
        return { outcome: 'domain_taken' };
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async createContactInquiry(input: {
    name: string;
    email: string;
    message: string;
    uid?: string | null;
  }): Promise<ContactInquiry> {
    const now = new Date();
    const res = await this.pool.query(
      `INSERT INTO contact_inquiries (name, email, message, uid, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'New', $5, $5)
       RETURNING inquiry_id, name, email, message, uid, status, admin_note, created_at, updated_at`,
      [input.name.trim(), input.email.trim(), input.message.trim(), input.uid ?? null, now]
    );
    return mapInquiryRow(res.rows[0]);
  }

  async listContactInquiries(): Promise<ContactInquiry[]> {
    const res = await this.pool.query(
      `SELECT inquiry_id, name, email, message, uid, status, admin_note, created_at, updated_at
       FROM contact_inquiries
       ORDER BY created_at DESC
       LIMIT 200`
    );
    return res.rows.map(mapInquiryRow);
  }

  async updateContactInquiry(
    inquiryId: number,
    patch: { status?: ContactInquiry['status']; adminNote?: string }
  ): Promise<ContactInquiry | null> {
    const res = await this.pool.query(
      `UPDATE contact_inquiries
       SET status = COALESCE($2, status),
           admin_note = COALESCE($3, admin_note),
           updated_at = NOW()
       WHERE inquiry_id = $1
       RETURNING inquiry_id, name, email, message, uid, status, admin_note, created_at, updated_at`,
      [inquiryId, patch.status ?? null, patch.adminNote ?? null]
    );
    return res.rows[0] ? mapInquiryRow(res.rows[0]) : null;
  }

  async isAdminStaffEmail(email: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT active FROM admin_staff WHERE email = $1 LIMIT 1`,
      [email.trim().toLowerCase()]
    );
    return Boolean(res.rows[0]?.active);
  }

  async listAdminStaff(): Promise<AdminStaffMember[]> {
    const res = await this.pool.query(
      `SELECT email, role, active, added_by, created_at
       FROM admin_staff
       ORDER BY created_at ASC`
    );
    return res.rows.map((r) => ({
      email: String(r.email),
      role: r.role === 'owner' ? 'owner' : 'staff',
      active: Boolean(r.active),
      addedBy: String(r.added_by),
      createdAt: toIsoString(r.created_at),
    }));
  }

  async upsertAdminStaff(input: {
    email: string;
    role: 'owner' | 'staff';
    active: boolean;
    addedBy: string;
  }): Promise<AdminStaffMember> {
    const cleanEmail = input.email.trim().toLowerCase();
    const res = await this.pool.query(
      `INSERT INTO admin_staff (email, role, active, added_by, created_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (email) DO UPDATE SET
         role = EXCLUDED.role,
         active = EXCLUDED.active,
         added_by = EXCLUDED.added_by
       RETURNING email, role, active, added_by, created_at`,
      [cleanEmail, input.role, input.active, input.addedBy]
    );
    const r = res.rows[0];
    return {
      email: String(r.email),
      role: r.role === 'owner' ? 'owner' : 'staff',
      active: Boolean(r.active),
      addedBy: String(r.added_by),
      createdAt: toIsoString(r.created_at),
    };
  }

  async logAdminAction(input: {
    actorEmail: string;
    action: string;
    targetType: string;
    targetId: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO admin_audit_logs (actor_email, action, target_type, target_id, details_json, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, NOW())`,
      [
        input.actorEmail,
        input.action.slice(0, 120),
        input.targetType.slice(0, 80),
        input.targetId.slice(0, 120),
        JSON.stringify(input.details ?? {}),
      ]
    );
  }

  async listAdminAuditLogs(limit = 100): Promise<AdminAuditLog[]> {
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const res = await this.pool.query(
      `SELECT audit_id, actor_email, action, target_type, target_id, details_json, created_at
       FROM admin_audit_logs
       ORDER BY created_at DESC
       LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map((r) => ({
      id: Number(r.audit_id),
      actorEmail: String(r.actor_email),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: String(r.target_id),
      details:
        r.details_json && typeof r.details_json === 'object'
          ? (r.details_json as Record<string, unknown>)
          : {},
      createdAt: toIsoString(r.created_at),
    }));
  }

  async getAdminOverviewStats(): Promise<AdminOverviewStats> {
    const [acctRes, depRes, ordRes, tktRes, inqRes] = await Promise.all([
      this.pool.query(
        `SELECT COUNT(*)::int AS total_users, COALESCE(SUM(balance_paise), 0)::bigint AS liability_paise
         FROM wallet_accounts`
      ),
      this.pool.query(
        `SELECT COALESCE(SUM(verified_amount_paise), 0)::bigint AS deposits_paise
         FROM wallet_ledger`
      ),
      this.pool.query(
        `SELECT
           COUNT(*)::int AS total_orders,
           COUNT(*) FILTER (WHERE status IN ('Pending', 'In Progress', 'Processing'))::int AS pending_orders,
           COALESCE(SUM(CASE WHEN status <> 'Cancelled' THEN charge_paise ELSE 0 END), 0)::bigint AS revenue_paise,
           COALESCE(SUM(CASE WHEN status <> 'Cancelled' THEN provider_cost_paise ELSE 0 END), 0)::bigint AS cost_paise,
           COALESCE(SUM(CASE WHEN status <> 'Cancelled' THEN profit_paise ELSE 0 END), 0)::bigint AS profit_paise
         FROM smm_orders`
      ),
      this.pool.query(`SELECT COUNT(*)::int AS open_tickets FROM support_tickets WHERE status = 'Open'`),
      this.pool.query(`SELECT COUNT(*)::int AS new_inquiries FROM contact_inquiries WHERE status = 'New'`),
    ]);

    const a = acctRes.rows[0] ?? {};
    const d = depRes.rows[0] ?? {};
    const o = ordRes.rows[0] ?? {};
    const t = tktRes.rows[0] ?? {};
    const iq = inqRes.rows[0] ?? {};

    return {
      totalUsers: Number(a.total_users ?? 0),
      totalWalletLiabilityInr: parseBigIntPaise(a.liability_paise) / 100,
      totalDepositsInr: parseBigIntPaise(d.deposits_paise) / 100,
      totalOrders: Number(o.total_orders ?? 0),
      pendingOrders: Number(o.pending_orders ?? 0),
      totalRevenueInr: parseBigIntPaise(o.revenue_paise) / 100,
      totalProviderCostInr: parseBigIntPaise(o.cost_paise) / 100,
      netProfitInr: parseSignedBigIntPaise(o.profit_paise) / 100,
      openTickets: Number(t.open_tickets ?? 0),
      newInquiries: Number(iq.new_inquiries ?? 0),
    };
  }

  async listAllOrdersForAdmin(limit = 200): Promise<SmmOrder[]> {
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const res = await this.pool.query(
      `SELECT ${ORDER_SELECT_COLUMNS}
       FROM smm_orders
       ORDER BY order_id DESC
       LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map(mapOrderRow);
  }

  async getOrderByIdForAdmin(orderId: number): Promise<SmmOrder | null> {
    const res = await this.pool.query(
      `SELECT ${ORDER_SELECT_COLUMNS}
       FROM smm_orders
       WHERE order_id = $1
       LIMIT 1`,
      [orderId]
    );
    return res.rows[0] ? mapOrderRow(res.rows[0]) : null;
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

    const now = new Date();
    const res = await this.pool.query(
      `UPDATE smm_orders
       SET status = COALESCE($2, status),
           dispatch_status = COALESCE($3, dispatch_status),
           provider_order_id = CASE WHEN $4::boolean THEN $5 ELSE provider_order_id END,
           provider_cost_paise = COALESCE($6, provider_cost_paise),
           profit_paise = charge_paise - COALESCE($6, provider_cost_paise),
           failure_reason = CASE WHEN $7::boolean THEN $8 ELSE failure_reason END,
           remains = CASE WHEN $2 = 'Completed' THEN 0 ELSE remains END,
           cancel_allowed = CASE WHEN $2 = 'Completed' THEN FALSE ELSE cancel_allowed END,
           last_synced_at = $9,
           updated_at = $9
       WHERE order_id = $1
       RETURNING ${ORDER_SELECT_COLUMNS}`,
      [
        input.orderId,
        input.status ?? null,
        input.dispatchStatus ?? null,
        input.providerOrderId !== undefined,
        input.providerOrderId ?? null,
        input.providerCostPaise ?? null,
        input.failureReason !== undefined,
        input.failureReason ? input.failureReason.slice(0, 240) : null,
        now,
      ]
    );
    if (!res.rows[0]) return null;
    const mapped = mapOrderRow(res.rows[0]);
    await this.logAdminAction({
      actorEmail: input.actorEmail,
      action: 'order_admin_update',
      targetType: 'smm_order',
      targetId: String(input.orderId),
      details: { status: mapped.status, dispatchStatus: mapped.dispatchStatus },
    });
    return { order: mapped, refundedPaise: 0 };
  }

  async listAllCustomersForAdmin(limit = 200): Promise<AdminCustomerSummary[]> {
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const res = await this.pool.query(
      `SELECT
         wa.uid,
         wa.balance_paise,
         wa.spent_paise,
         wa.total_orders,
         wa.created_at,
         wa.updated_at,
         (
           SELECT ps.email FROM payment_sessions ps
           WHERE ps.uid = wa.uid AND ps.email IS NOT NULL
           ORDER BY ps.created_at DESC
           LIMIT 1
         ) AS email,
         (
           SELECT COUNT(*)::int FROM wallet_ledger wl WHERE wl.uid = wa.uid
         ) AS ledger_count
       FROM wallet_accounts wa
       ORDER BY wa.updated_at DESC
       LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map((r) => ({
      uid: String(r.uid),
      email: typeof r.email === 'string' ? r.email : null,
      balanceInr: parseBigIntPaise(r.balance_paise) / 100,
      spentInr: parseBigIntPaise(r.spent_paise) / 100,
      totalOrders: parseNonNegInt(r.total_orders),
      ledgerCount: Number(r.ledger_count ?? 0),
      createdAt: toIsoString(r.created_at),
      updatedAt: toIsoString(r.updated_at),
    }));
  }

  async adjustCustomerWalletAtomic(input: {
    uid: string;
    deltaPaise: number;
    reason: string;
    actorEmail: string;
  }): Promise<{ ok: boolean; balancePaise: number; error?: string }> {
    const client = await this.pool.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;

      await client.query(
        `INSERT INTO wallet_accounts (uid, currency, balance_paise)
         VALUES ($1, 'INR', 0)
         ON CONFLICT (uid) DO NOTHING`,
        [input.uid]
      );
      const acctRes = await client.query(
        `SELECT balance_paise FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
        [input.uid]
      );
      const cur = acctRes.rows[0] ? parseBigIntPaise(acctRes.rows[0].balance_paise) : 0;
      const next = cur + input.deltaPaise;
      if (next < 0) {
        await client.query('ROLLBACK');
        inTx = false;
        return { ok: false, balancePaise: cur, error: 'Wallet balance cannot go below ₹0.00.' };
      }

      const now = new Date();
      const updAcct = await client.query(
        `UPDATE wallet_accounts
         SET balance_paise = $2, updated_at = $3
         WHERE uid = $1
         RETURNING balance_paise`,
        [input.uid, next, now]
      );
      const finalBal = parseBigIntPaise(updAcct.rows[0]?.balance_paise);

      const txType = input.deltaPaise >= 0 ? 'admin_credit' : 'admin_debit';
      const txId = `ADM_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      await client.query(
        `INSERT INTO wallet_transactions (
          tx_id, uid, tx_type, delta_paise, balance_after_paise, reference_id, description, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          txId,
          input.uid,
          txType,
          input.deltaPaise,
          finalBal,
          input.actorEmail,
          `Admin adjustment by ${input.actorEmail}: ${input.reason}`.slice(0, 200),
          now,
        ]
      );

      await client.query(
        `INSERT INTO admin_audit_logs (actor_email, action, target_type, target_id, details_json, created_at)
         VALUES ($1, $2, 'wallet_account', $3, $4::jsonb, $5)`,
        [
          input.actorEmail,
          input.deltaPaise >= 0 ? 'wallet_admin_credit' : 'wallet_admin_debit',
          input.uid,
          JSON.stringify({ deltaPaise: input.deltaPaise, balanceAfterPaise: finalBal, reason: input.reason }),
          now,
        ]
      );

      await client.query('COMMIT');
      inTx = false;
      return { ok: true, balancePaise: finalBal };
    } catch (err) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async listAllPaymentsForAdmin(
    limit = 150
  ): Promise<{ sessions: AdminPaymentSessionRow[]; ledger: AdminPaymentLedgerRow[] }> {
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const [sessRes, ledRes] = await Promise.all([
      this.pool.query(
        `SELECT session_id, uid, email, mode, external_order_id, amount_paise, bonus_paise, total_credit_paise, status, payment_ref, created_at, credited_at
         FROM payment_sessions
         ORDER BY created_at DESC
         LIMIT $1`,
        [safeLimit]
      ),
      this.pool.query(
        `SELECT transaction_id, uid, session_id, gateway_order_id, transaction_reference, verified_amount_paise, bonus_paise, total_credit_paise, source, verified_at
         FROM wallet_ledger
         ORDER BY verified_at DESC
         LIMIT $1`,
        [safeLimit]
      ),
    ]);

    return {
      sessions: sessRes.rows.map((s) => ({
        sessionId: String(s.session_id),
        uid: String(s.uid),
        email: String(s.email),
        mode: s.mode === 'direct_upi' ? 'direct_upi' : 'famgateway',
        externalOrderId: typeof s.external_order_id === 'string' ? s.external_order_id : null,
        amountInr: parseBigIntPaise(s.amount_paise) / 100,
        bonusInr: parseBigIntPaise(s.bonus_paise) / 100,
        totalCreditInr: parseBigIntPaise(s.total_credit_paise) / 100,
        status: s.status === 'paid' ? 'paid' : s.status === 'expired' ? 'expired' : 'pending',
        paymentRef: typeof s.payment_ref === 'string' ? s.payment_ref : null,
        createdAt: toIsoString(s.created_at),
        creditedAt: s.credited_at ? toIsoString(s.credited_at) : null,
      })),
      ledger: ledRes.rows.map((l) => ({
        transactionId: String(l.transaction_id),
        uid: String(l.uid),
        sessionId: String(l.session_id),
        gatewayOrderId: String(l.gateway_order_id),
        transactionReference: String(l.transaction_reference),
        verifiedAmountInr: parseBigIntPaise(l.verified_amount_paise) / 100,
        bonusInr: parseBigIntPaise(l.bonus_paise) / 100,
        totalCreditInr: parseBigIntPaise(l.total_credit_paise) / 100,
        source: l.source === 'poll' ? 'poll' : 'webhook',
        verifiedAt: toIsoString(l.verified_at),
      })),
    };
  }

  async listAllTicketsForAdmin(limit = 150): Promise<Array<SupportTicket & { uid: string }>> {
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const res = await this.pool.query(
      `SELECT ticket_id, uid, subject, category, order_id, status, messages_json, updated_at
       FROM support_tickets
       ORDER BY updated_at DESC
       LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map((r) => ({
      ...mapTicketRow(r),
      uid: String(r.uid),
    }));
  }

  async adminReplyTicket(input: {
    ticketId: number;
    text: string;
    status?: SupportTicket['status'];
    actorEmail: string;
  }): Promise<SupportTicket | null> {
    const now = new Date();
    const msgTime = now.toISOString().slice(0, 16).replace('T', ' ');
    const msgObj = [{ sender: 'support', text: input.text.trim(), time: msgTime }];
    const nextStatus = input.status ?? 'Answered';
    const res = await this.pool.query(
      `UPDATE support_tickets
       SET status = $2,
           updated_at = $3,
           messages_json = messages_json || $4::jsonb
       WHERE ticket_id = $1
       RETURNING ticket_id, uid, subject, category, order_id, status, messages_json, updated_at`,
      [input.ticketId, nextStatus, now, JSON.stringify(msgObj)]
    );
    if (!res.rows[0]) return null;
    const uid = String(res.rows[0].uid);
    const ticket = mapTicketRow(res.rows[0]);
    await this.pool.query(
      `INSERT INTO order_notifications (uid, order_id, kind, message, is_read, created_at)
       VALUES ($1, NULL, 'ticket_replied', $2, FALSE, $3)`,
      [uid, `Support replied to your ticket #${ticket.id}: "${ticket.subject}"`.slice(0, 500), now]
    );
    await this.logAdminAction({
      actorEmail: input.actorEmail,
      action: 'ticket_admin_reply',
      targetType: 'support_ticket',
      targetId: String(input.ticketId),
      details: { status: ticket.status },
    });
    return ticket;
  }
}
