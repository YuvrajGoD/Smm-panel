import crypto from 'node:crypto';
import pg from 'pg';
import type {
  AtomicCreditInput,
  AtomicCreditResult,
  PaymentStore,
  QrSessionRecord,
  WalletLedgerEntry,
  WalletPersistenceMode,
  WalletSummary,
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
 * database UNIQUE constraints, and append-only immutable wallet_ledger rows.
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

  /**
   * Executes a single ACID PostgreSQL transaction with row-level locking (FOR UPDATE)
   * and deterministic idempotency_keys + UNIQUE constraints so concurrent webhook
   * and polling requests across multiple Vercel instances can NEVER double-credit.
   */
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

      // 1. Lock the payment session row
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

      // Already paid: return idempotent duplicate result with current authoritative balance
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

      // 2. Claim global idempotency keys for BOTH gateway order ID and UTR/transaction ref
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

      // 3. Ensure wallet account exists and lock its row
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

      // 4. Write immutable append-only ledger entry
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

      // 5. Mark session paid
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

      // 6. Atomically increment wallet balance (integer paise)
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
          // Ignore rollback failure after broken connection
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
        `SELECT balance_paise FROM wallet_accounts WHERE uid = $1 LIMIT 1`,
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

    const balancePaise = acctRes.rows[0] ? parseBigIntPaise(acctRes.rows[0].balance_paise) : 0;
    const ledger = ledgerRes.rows.map(mapLedgerRow);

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
        'Wallet balance and transaction history are stored durably in Neon PostgreSQL using atomic transactions and immutable ledger entries.',
    };
  }
}
