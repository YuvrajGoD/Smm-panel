import crypto from 'node:crypto';
import pg from 'pg';
import type {
  ChildPanelOrder,
  CurrencyCode,
  OrderStatus,
  PlatformKey,
  SmmOrder,
  SupportTicket,
} from '../../src/types/smm.ts';
import {
  hashApiKey,
  type AtomicChildPanelResult,
  type AtomicCreditInput,
  type AtomicCreditResult,
  type AtomicOrderCancelResult,
  type AtomicOrderPlaceResult,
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

function mapOrderRow(row: Record<string, unknown>): SmmOrder {
  const chargePaise = parseBigIntPaise(row.charge_paise);
  const runs = row.drip_runs != null ? Number(row.drip_runs) : 0;
  const interval = row.drip_interval_minutes != null ? Number(row.drip_interval_minutes) : 60;
  return {
    id: Number(row.order_id),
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
      `SELECT
        order_id, uid, service_id, service_name, platform, target_link,
        quantity, charge_paise, start_count, remains, status,
        drip_runs, drip_interval_minutes, refill_requested, refill_allowed, cancel_allowed,
        created_at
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
        const orderInsert = await client.query(
          `INSERT INTO smm_orders (
            uid, service_id, service_name, platform, target_link,
            quantity, charge_paise, start_count, remains, status,
            drip_runs, drip_interval_minutes, refill_requested, refill_allowed, cancel_allowed,
            created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, 0, $6, 'Pending', $8, $9, FALSE, $10, $11, $12, $12
          )
          RETURNING
            order_id, uid, service_id, service_name, platform, target_link,
            quantity, charge_paise, start_count, remains, status,
            drip_runs, drip_interval_minutes, refill_requested, refill_allowed, cancel_allowed,
            created_at`,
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
        `SELECT
          order_id, uid, service_id, service_name, platform, target_link,
          quantity, charge_paise, start_count, remains, status,
          drip_runs, drip_interval_minutes, refill_requested, refill_allowed, cancel_allowed,
          created_at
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
         SET status = 'Cancelled', cancel_allowed = FALSE, remains = 0, updated_at = $3
         WHERE order_id = $1 AND uid = $2 AND status <> 'Cancelled'
         RETURNING
           order_id, uid, service_id, service_name, platform, target_link,
           quantity, charge_paise, start_count, remains, status,
           drip_runs, drip_interval_minutes, refill_requested, refill_allowed, cancel_allowed,
           created_at`,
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
       RETURNING
         order_id, uid, service_id, service_name, platform, target_link,
         quantity, charge_paise, start_count, remains, status,
         drip_runs, drip_interval_minutes, refill_requested, refill_allowed, cancel_allowed,
         created_at`,
      [orderId, uid]
    );
    return res.rows[0] ? mapOrderRow(res.rows[0]) : null;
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
}
