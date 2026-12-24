import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  handleCheckQrStatus,
  handleFamGatewayWebhook,
  handlePaymentsConfig,
  handleWalletSummary,
} from './famgatewayHandlers.ts';
import {
  NeonPaymentStore,
  isValidPostgresUrl,
  type PgClientLike,
  type PgPoolLike,
  type PgQueryResult,
} from './neonPaymentStore.ts';
import { isProductionDatabaseMissing, type QrSessionRecord } from './paymentStore.ts';
import {
  clearRateLimitsForTests,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';

const TEST_API_KEY = 'fg_test_only_neon_suite_000111222';

interface MockDbState {
  walletAccounts: Map<
    string,
    {
      uid: string;
      currency: string;
      balance_paise: bigint;
      spent_paise: bigint;
      total_orders: number;
      api_key_hash: string | null;
      created_at: Date;
      updated_at: Date;
    }
  >;
  paymentSessions: Map<string, Record<string, unknown>>;
  walletLedger: Map<string, Record<string, unknown>>;
  walletTransactions: Map<string, Record<string, unknown>>;
  idempotencyKeys: Map<string, { key_hash: string; key_type: string; session_id: string; created_at: Date }>;
  smmOrders: Map<number, Record<string, unknown>>;
  supportTickets: Map<number, Record<string, unknown>>;
  childPanels: Map<string, Record<string, unknown>>;
  nextOrderId: number;
  nextTicketId: number;
}

function createEmptyDbState(): MockDbState {
  return {
    walletAccounts: new Map(),
    paymentSessions: new Map(),
    walletLedger: new Map(),
    walletTransactions: new Map(),
    idempotencyKeys: new Map(),
    smmOrders: new Map(),
    supportTickets: new Map(),
    childPanels: new Map(),
    nextOrderId: 100001,
    nextTicketId: 1001,
  };
}

function cloneDbState(state: MockDbState): MockDbState {
  return {
    walletAccounts: new Map(Array.from(state.walletAccounts.entries()).map(([k, v]) => [k, { ...v }])),
    paymentSessions: new Map(Array.from(state.paymentSessions.entries()).map(([k, v]) => [k, { ...v }])),
    walletLedger: new Map(Array.from(state.walletLedger.entries()).map(([k, v]) => [k, { ...v }])),
    walletTransactions: new Map(Array.from(state.walletTransactions.entries()).map(([k, v]) => [k, { ...v }])),
    idempotencyKeys: new Map(Array.from(state.idempotencyKeys.entries()).map(([k, v]) => [k, { ...v }])),
    smmOrders: new Map(Array.from(state.smmOrders.entries()).map(([k, v]) => [k, { ...v }])),
    supportTickets: new Map(Array.from(state.supportTickets.entries()).map(([k, v]) => [k, { ...v }])),
    childPanels: new Map(Array.from(state.childPanels.entries()).map(([k, v]) => [k, { ...v }])),
    nextOrderId: state.nextOrderId,
    nextTicketId: state.nextTicketId,
  };
}

function pgUniqueError(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = '23505';
  return err;
}

/**
 * Faithful transactional in-memory mock of a PostgreSQL Pool (MOCKED — NOT a real Neon DB).
 * Simulates BEGIN/COMMIT/ROLLBACK snapshots, serialized FOR UPDATE row locking,
 * UNIQUE constraint enforcement (error 23505), BIGINT paise returned as strings (like node-pg),
 * and optional fault injection mid-transaction.
 */
export function createMockPgPool(
  backingState: MockDbState = createEmptyDbState(),
  options?: { failOnUpdateWalletAccount?: boolean; failOnRead?: boolean }
): {
  pool: PgPoolLike;
  state: MockDbState;
  stats: { begins: number; commits: number; rollbacks: number; queries: string[] };
} {
  const stats = { begins: 0, commits: 0, rollbacks: 0, queries: [] as string[] };
  let txLock: Promise<void> = Promise.resolve();

  const execAgainst = (db: MockDbState, text: string, values: unknown[] = []): PgQueryResult => {
    const sql = text.replace(/\s+/g, ' ').trim();
    stats.queries.push(sql);

    if (sql.startsWith('INSERT INTO payment_sessions')) {
      const [
        session_id, uid, email, mode, external_order_id,
        payable_amount_paise, amount_paise, bonus_rate, bonus_paise, total_credit_paise,
        status, payment_ref, credited_at, created_at, expires_at,
      ] = values;
      if (db.paymentSessions.has(String(session_id))) {
        throw pgUniqueError('duplicate session_id');
      }
      if (external_order_id != null) {
        for (const existing of db.paymentSessions.values()) {
          if (existing.external_order_id === external_order_id) {
            throw pgUniqueError('duplicate external_order_id');
          }
        }
      }
      const row: Record<string, unknown> = {
        session_id: String(session_id),
        uid: String(uid),
        email: String(email),
        mode: String(mode),
        external_order_id: external_order_id == null ? null : String(external_order_id),
        payable_amount_paise: String(payable_amount_paise),
        amount_paise: String(amount_paise),
        bonus_rate: Number(bonus_rate),
        bonus_paise: String(bonus_paise),
        total_credit_paise: String(total_credit_paise),
        currency: 'INR',
        status: String(status),
        payment_ref: payment_ref == null ? null : String(payment_ref),
        credited_at: credited_at ?? null,
        created_at,
        expires_at,
      };
      db.paymentSessions.set(String(session_id), row);
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes('FROM payment_sessions') && sql.includes('WHERE session_id = $1')) {
      if (options?.failOnRead) throw new Error('simulated postgres read error');
      const row = db.paymentSessions.get(String(values[0]));
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (sql.includes('FROM payment_sessions') && sql.includes('WHERE external_order_id = $1')) {
      if (options?.failOnRead) throw new Error('simulated postgres read error');
      for (const row of db.paymentSessions.values()) {
        if (row.external_order_id === String(values[0])) {
          return { rows: [{ ...row }], rowCount: 1 };
        }
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('UPDATE payment_sessions') && sql.includes("SET status = 'expired'")) {
      const row = db.paymentSessions.get(String(values[0]));
      if (row && row.status === 'pending') {
        row.status = 'expired';
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('INSERT INTO idempotency_keys')) {
      const [key_hash, session_id] = values;
      const hashStr = String(key_hash);
      if (db.idempotencyKeys.has(hashStr)) {
        return { rows: [], rowCount: 0 };
      }
      const key_type = sql.includes("'gateway_order'") ? 'gateway_order' : 'transaction_ref';
      db.idempotencyKeys.set(hashStr, {
        key_hash: hashStr,
        key_type,
        session_id: String(session_id),
        created_at: new Date(),
      });
      return { rows: [{ key_hash: hashStr }], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO wallet_accounts')) {
      const uid = String(values[0]);
      if (sql.includes('api_key_hash')) {
        const keyHash = String(values[1]);
        const existing = db.walletAccounts.get(uid);
        if (existing) {
          existing.api_key_hash = keyHash;
          existing.updated_at = new Date();
        } else {
          db.walletAccounts.set(uid, {
            uid,
            currency: 'INR',
            balance_paise: 0n,
            spent_paise: 0n,
            total_orders: 0,
            api_key_hash: keyHash,
            created_at: new Date(),
            updated_at: new Date(),
          });
        }
        return { rows: [], rowCount: 1 };
      }
      if (!db.walletAccounts.has(uid)) {
        db.walletAccounts.set(uid, {
          uid,
          currency: 'INR',
          balance_paise: 0n,
          spent_paise: 0n,
          total_orders: 0,
          api_key_hash: null,
          created_at: new Date(),
          updated_at: new Date(),
        });
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes('FROM wallet_accounts WHERE api_key_hash = $1')) {
      const keyHash = String(values[0]);
      for (const acct of db.walletAccounts.values()) {
        if (acct.api_key_hash === keyHash) {
          return { rows: [{ uid: acct.uid }], rowCount: 1 };
        }
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('FROM wallet_accounts WHERE uid = $1')) {
      if (options?.failOnRead) throw new Error('simulated postgres read error');
      const acct = db.walletAccounts.get(String(values[0]));
      return {
        rows: acct
          ? [
              {
                balance_paise: acct.balance_paise.toString(),
                spent_paise: acct.spent_paise.toString(),
                total_orders: acct.total_orders,
              },
            ]
          : [],
        rowCount: acct ? 1 : 0,
      };
    }

    if (sql.startsWith('INSERT INTO wallet_ledger')) {
      const [
        transaction_id, uid, session_id, gateway_order_id, transaction_reference,
        expected_amount_paise, verified_amount_paise, bonus_paise, total_credit_paise,
        source, created_at, verified_at,
      ] = values;
      for (const existing of db.walletLedger.values()) {
        if (existing.session_id === session_id) throw pgUniqueError('duplicate session_id in ledger');
        if (existing.gateway_order_id === gateway_order_id) throw pgUniqueError('duplicate gateway_order_id in ledger');
        if (existing.transaction_reference === transaction_reference) throw pgUniqueError('duplicate transaction_reference in ledger');
      }
      const row: Record<string, unknown> = {
        transaction_id: String(transaction_id),
        uid: String(uid),
        provider: 'famgateway',
        session_id: String(session_id),
        gateway_order_id: String(gateway_order_id),
        transaction_reference: String(transaction_reference),
        expected_amount_paise: String(expected_amount_paise),
        verified_amount_paise: String(verified_amount_paise),
        currency: 'INR',
        bonus_paise: String(bonus_paise),
        total_credit_paise: String(total_credit_paise),
        source: String(source),
        status: 'completed',
        created_at,
        verified_at,
      };
      db.walletLedger.set(String(transaction_id), row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE payment_sessions') && sql.includes("SET status = 'paid'")) {
      const [session_id, payment_ref, credited_at] = values;
      const row = db.paymentSessions.get(String(session_id));
      if (!row || row.status === 'paid') {
        return { rows: [], rowCount: 0 };
      }
      row.status = 'paid';
      row.payment_ref = String(payment_ref);
      row.credited_at = credited_at;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE wallet_accounts')) {
      if (options?.failOnUpdateWalletAccount) {
        throw new Error('simulated mid-transaction database crash');
      }
      const uid = String(values[0]);
      const acct = db.walletAccounts.get(uid);
      if (!acct) throw new Error('wallet_accounts row missing');

      if (sql.includes('balance_paise = balance_paise - $2') && sql.includes('total_orders = total_orders + $3')) {
        const debit = BigInt(String(values[1]));
        const ordCount = Number(values[2]);
        if (acct.balance_paise < debit) return { rows: [], rowCount: 0 };
        acct.balance_paise -= debit;
        acct.spent_paise += debit;
        acct.total_orders += ordCount;
        acct.updated_at = values[3] as Date;
        return {
          rows: [
            {
              balance_paise: acct.balance_paise.toString(),
              spent_paise: acct.spent_paise.toString(),
              total_orders: acct.total_orders,
            },
          ],
          rowCount: 1,
        };
      }

      if (sql.includes('balance_paise = balance_paise - $2') && !sql.includes('total_orders')) {
        const debit = BigInt(String(values[1]));
        if (acct.balance_paise < debit) return { rows: [], rowCount: 0 };
        acct.balance_paise -= debit;
        acct.spent_paise += debit;
        acct.updated_at = values[2] as Date;
        return { rows: [{ balance_paise: acct.balance_paise.toString() }], rowCount: 1 };
      }

      if (sql.includes('GREATEST(0, spent_paise - $2)')) {
        const refund = BigInt(String(values[1]));
        acct.balance_paise += refund;
        acct.spent_paise = acct.spent_paise > refund ? acct.spent_paise - refund : 0n;
        acct.updated_at = values[2] as Date;
        return { rows: [{ balance_paise: acct.balance_paise.toString() }], rowCount: 1 };
      }

      const [, creditDelta, updated_at] = values;
      acct.balance_paise += BigInt(String(creditDelta));
      acct.updated_at = updated_at as Date;
      return { rows: [{ balance_paise: acct.balance_paise.toString() }], rowCount: 1 };
    }

    if (sql.includes('FROM wallet_ledger WHERE uid = $1')) {
      if (options?.failOnRead) throw new Error('simulated postgres read error');
      const rows = Array.from(db.walletLedger.values())
        .filter((r) => r.uid === String(values[0]))
        .sort((a, b) => new Date(b.verified_at as Date).getTime() - new Date(a.verified_at as Date).getTime())
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('INSERT INTO smm_orders')) {
      const orderId = db.nextOrderId++;
      const [
        uid, service_id, service_name, platform, target_link,
        quantity, charge_paise, drip_runs, drip_interval_minutes,
        refill_allowed, cancel_allowed, now,
      ] = values;
      const row: Record<string, unknown> = {
        order_id: orderId,
        uid: String(uid),
        service_id: Number(service_id),
        service_name: String(service_name),
        platform: String(platform),
        target_link: String(target_link),
        quantity: Number(quantity),
        charge_paise: String(charge_paise),
        start_count: 0,
        remains: Number(quantity),
        status: 'Pending',
        drip_runs: drip_runs ?? null,
        drip_interval_minutes: drip_interval_minutes ?? null,
        refill_requested: false,
        refill_allowed: Boolean(refill_allowed),
        cancel_allowed: Boolean(cancel_allowed),
        created_at: now,
      };
      db.smmOrders.set(orderId, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM smm_orders WHERE uid = $1')) {
      const rows = Array.from(db.smmOrders.values())
        .filter((r) => r.uid === String(values[0]))
        .sort((a, b) => Number(b.order_id) - Number(a.order_id))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes('FROM smm_orders WHERE order_id = $1 AND uid = $2')) {
      const row = db.smmOrders.get(Number(values[0]));
      if (row && row.uid === String(values[1])) {
        return { rows: [{ ...row }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('UPDATE smm_orders') && sql.includes("SET status = 'Cancelled'")) {
      const [orderId, uid] = values;
      const row = db.smmOrders.get(Number(orderId));
      if (!row || row.uid !== String(uid) || row.status === 'Cancelled') {
        return { rows: [], rowCount: 0 };
      }
      row.status = 'Cancelled';
      row.cancel_allowed = false;
      row.remains = 0;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE smm_orders') && sql.includes('SET refill_requested = TRUE')) {
      const [orderId, uid] = values;
      const row = db.smmOrders.get(Number(orderId));
      if (!row || row.uid !== String(uid) || !row.refill_allowed || row.status === 'Cancelled') {
        return { rows: [], rowCount: 0 };
      }
      row.refill_requested = true;
      if (row.status === 'Partial') row.status = 'In Progress';
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO wallet_transactions')) {
      const [tx_id, uid, , delta_paise, balance_after_paise, reference_id, description, created_at] = values;
      const tx_type = sql.includes("'order_debit'")
        ? 'order_debit'
        : sql.includes("'order_refund'")
        ? 'order_refund'
        : 'child_panel_debit';
      db.walletTransactions.set(String(tx_id), {
        tx_id: String(tx_id),
        uid: String(uid),
        tx_type,
        delta_paise: String(delta_paise),
        balance_after_paise: String(balance_after_paise),
        reference_id: String(reference_id),
        description: String(description),
        created_at,
      });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO support_tickets')) {
      const ticketId = db.nextTicketId++;
      const [uid, subject, category, order_id, messagesJson, now] = values;
      const row: Record<string, unknown> = {
        ticket_id: ticketId,
        uid: String(uid),
        subject: String(subject),
        category: String(category),
        order_id: order_id ?? null,
        status: 'Open',
        messages_json: JSON.parse(String(messagesJson)),
        updated_at: now,
      };
      db.supportTickets.set(ticketId, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM support_tickets WHERE uid = $1')) {
      const rows = Array.from(db.supportTickets.values())
        .filter((r) => r.uid === String(values[0]))
        .sort((a, b) => Number(b.ticket_id) - Number(a.ticket_id))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('UPDATE support_tickets')) {
      const [ticketId, uid, now, msgJson] = values;
      const row = db.supportTickets.get(Number(ticketId));
      if (!row || row.uid !== String(uid)) {
        return { rows: [], rowCount: 0 };
      }
      const prevMsgs = Array.isArray(row.messages_json) ? row.messages_json : [];
      const added = JSON.parse(String(msgJson)) as unknown[];
      row.messages_json = [...prevMsgs, ...added];
      row.status = 'Open';
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO child_panels')) {
      const [panel_id, uid, domain, currency, admin_username, monthly_price_paise, now] = values;
      for (const existing of db.childPanels.values()) {
        if (existing.domain === String(domain)) {
          throw pgUniqueError('duplicate child_panels.domain');
        }
      }
      const row: Record<string, unknown> = {
        panel_id: String(panel_id),
        uid: String(uid),
        domain: String(domain),
        currency: String(currency),
        admin_username: String(admin_username),
        monthly_price_paise: String(monthly_price_paise),
        status: 'Deploying',
        created_at: now,
      };
      db.childPanels.set(String(panel_id), row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM child_panels WHERE uid = $1')) {
      const rows = Array.from(db.childPanels.values())
        .filter((r) => r.uid === String(values[0]))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    throw new Error(`Unhandled mock SQL query: ${sql}`);
  };

  const pool: PgPoolLike = {
    async query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<PgQueryResult<T>> {
      return execAgainst(backingState, text, values) as PgQueryResult<T>;
    },
    async connect(): Promise<PgClientLike> {
      let releaseLock: (() => void) | null = null;
      let txSnapshot: MockDbState | null = null;
      let inTx = false;

      const client: PgClientLike = {
        async query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<PgQueryResult<T>> {
          const cmd = text.trim().toUpperCase();
          if (cmd === 'BEGIN') {
            stats.begins += 1;
            const prev = txLock;
            txLock = new Promise<void>((resolve) => {
              releaseLock = resolve;
            });
            await prev;
            txSnapshot = cloneDbState(backingState);
            inTx = true;
            return { rows: [], rowCount: 0 };
          }
          if (cmd === 'COMMIT') {
            stats.commits += 1;
            if (txSnapshot) {
              backingState.walletAccounts = txSnapshot.walletAccounts;
              backingState.paymentSessions = txSnapshot.paymentSessions;
              backingState.walletLedger = txSnapshot.walletLedger;
              backingState.walletTransactions = txSnapshot.walletTransactions;
              backingState.idempotencyKeys = txSnapshot.idempotencyKeys;
              backingState.smmOrders = txSnapshot.smmOrders;
              backingState.supportTickets = txSnapshot.supportTickets;
              backingState.childPanels = txSnapshot.childPanels;
              backingState.nextOrderId = txSnapshot.nextOrderId;
              backingState.nextTicketId = txSnapshot.nextTicketId;
            }
            txSnapshot = null;
            inTx = false;
            releaseLock?.();
            releaseLock = null;
            return { rows: [], rowCount: 0 };
          }
          if (cmd === 'ROLLBACK') {
            stats.rollbacks += 1;
            txSnapshot = null;
            inTx = false;
            releaseLock?.();
            releaseLock = null;
            return { rows: [], rowCount: 0 };
          }
          const targetDb = inTx && txSnapshot ? txSnapshot : backingState;
          return execAgainst(targetDb, text, values) as PgQueryResult<T>;
        },
        release() {
          if (releaseLock) {
            releaseLock();
            releaseLock = null;
          }
        },
      };
      return client;
    },
  };

  return { pool, state: backingState, stats };
}

function makeSession(overrides: Partial<QrSessionRecord> = {}): QrSessionRecord {
  const now = Date.now();
  return {
    sessionId: 'QRNEON00001',
    uid: 'user_alice',
    email: 'alice@example.com',
    mode: 'famgateway',
    externalOrderId: 'FG_NEON_ORDER_1',
    payableAmountInr: 2000.03,
    payableAmountPaise: 200003,
    amountInr: 2000,
    amountPaise: 200000,
    bonusRate: 3,
    bonusInr: 60,
    bonusPaise: 6000,
    totalCreditInr: 2060,
    totalCreditPaise: 206000,
    status: 'pending',
    createdAt: now,
    expiresAt: now + 300_000,
    ...overrides,
  };
}

function makeMockReq(params: {
  method: string;
  headers?: Record<string, string | string[]>;
  rawBody?: Buffer;
  ip?: string;
}): ApiRequest {
  const stream = new Readable({ read() {} });
  if (params.rawBody) stream.push(params.rawBody);
  stream.push(null);
  const req = stream as unknown as ApiRequest;
  req.method = params.method;
  req.headers = params.headers ?? {};
  req.ip = params.ip ?? '203.0.113.55';
  req.rawBodyBuffer = params.rawBody;
  return req;
}

function makeMockRes() {
  const headers = new Map<string, string>();
  const holder = {
    statusCode: 200,
    jsonBody: {} as Record<string, unknown>,
    headers,
    res: {
      statusCode: 200,
      setHeader(k: string, v: string | number | readonly string[]) {
        headers.set(k.toLowerCase(), Array.isArray(v) ? v.join(',') : String(v));
      },
      status(code: number) {
        holder.statusCode = code;
        return holder.res;
      },
      json(body: unknown) {
        holder.jsonBody = body as Record<string, unknown>;
      },
      end(chunk?: string) {
        if (chunk) holder.jsonBody = JSON.parse(chunk) as Record<string, unknown>;
      },
    } as unknown as ApiResponse,
  };
  return holder;
}

function sign(raw: Buffer, secret = TEST_API_KEY): string {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex');
}

function mockVerifyResponse(payload: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

test('db/neon/schema.sql defines required tables, BIGINT paise, UNIQUE constraints, and immutability trigger', () => {
  const schemaPath = path.resolve(process.cwd(), 'db/neon/schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS wallet_accounts/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS payment_sessions/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS wallet_ledger/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS idempotency_keys/);
  assert.match(sql, /balance_paise BIGINT/);
  assert.match(sql, /external_order_id TEXT UNIQUE/);
  assert.match(sql, /gateway_order_id TEXT NOT NULL UNIQUE/);
  assert.match(sql, /transaction_reference TEXT NOT NULL UNIQUE/);
  assert.match(sql, /trg_wallet_ledger_immutable/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON wallet_ledger/);
});

test('isValidPostgresUrl accepts postgres/postgresql URLs and rejects invalid ones', () => {
  assert.equal(isValidPostgresUrl('postgresql://user:pass@ep-demo.neon.tech/neondb?sslmode=require'), true);
  assert.equal(isValidPostgresUrl('postgres://localhost:5432/pulsesmm'), true);
  assert.equal(isValidPostgresUrl('https://not-a-db.example.com'), false);
  assert.equal(isValidPostgresUrl(''), false);
});

test('[MOCKED POOL] NeonPaymentStore credits verified payment with exact BIGINT paise + bonus and immutable ledger row', async () => {
  const { pool, stats } = createMockPgPool();
  const store = new NeonPaymentStore(pool);
  assert.equal(store.durable, true);
  assert.equal(store.persistenceMode, 'neon_postgresql');

  await store.saveSession(makeSession());
  const credit = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRNEON00001',
    gatewayOrderId: 'FG_NEON_ORDER_1',
    transactionReference: 'UTR432198765432',
    verifiedAmountPaise: 200003,
    currency: 'INR',
    source: 'webhook',
  });

  assert.equal(credit.outcome, 'credited');
  assert.equal(credit.balancePaise, 206000);
  assert.equal(Object.isFrozen(credit.ledgerEntry), true);
  assert.equal(stats.begins, 1);
  assert.equal(stats.commits, 1);
  assert.equal(stats.rollbacks, 0);

  const summary = await store.getWalletSummary('user_alice');
  assert.equal(summary.balancePaise, 206000);
  assert.equal(summary.balanceInr, 2060);
  assert.equal(summary.ledgerCount, 1);
  assert.equal(summary.durable, true);
  assert.equal(summary.persistenceMode, 'neon_postgresql');
});

test('[MOCKED POOL] NeonPaymentStore rejects wrong amount, wrong order ID, and missing UTR with rollback', async () => {
  const { pool, stats } = createMockPgPool();
  const store = new NeonPaymentStore(pool);
  await store.saveSession(makeSession());

  const wrongAmt = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRNEON00001',
    gatewayOrderId: 'FG_NEON_ORDER_1',
    transactionReference: 'UTR111111111',
    verifiedAmountPaise: 10000,
    currency: 'INR',
    source: 'webhook',
  });
  assert.equal(wrongAmt.outcome, 'mismatch');
  assert.equal(wrongAmt.reason, 'amount_mismatch');

  const wrongOrder = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRNEON00001',
    gatewayOrderId: 'FG_WRONG_ORDER',
    transactionReference: 'UTR111111111',
    verifiedAmountPaise: 200003,
    currency: 'INR',
    source: 'webhook',
  });
  assert.equal(wrongOrder.outcome, 'mismatch');
  assert.equal(wrongOrder.reason, 'order_id_mismatch');

  const missingUtr = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRNEON00001',
    gatewayOrderId: 'FG_NEON_ORDER_1',
    transactionReference: '   ',
    verifiedAmountPaise: 200003,
    currency: 'INR',
    source: 'webhook',
  });
  assert.equal(missingUtr.outcome, 'mismatch');
  assert.equal(missingUtr.reason, 'missing_transaction_reference');

  assert.equal(stats.commits, 0);
  assert.equal(stats.rollbacks, 2);
  const summary = await store.getWalletSummary('user_alice');
  assert.equal(summary.balancePaise, 0);
  assert.equal(summary.ledgerCount, 0);
});

test('[MOCKED POOL] NeonPaymentStore blocks duplicate UTR reuse across different orders via idempotency rollback', async () => {
  const { pool } = createMockPgPool();
  const store = new NeonPaymentStore(pool);
  await store.saveSession(makeSession({ sessionId: 'QRSESS_A', externalOrderId: 'FG_ORD_A' }));
  await store.saveSession(makeSession({ sessionId: 'QRSESS_B', externalOrderId: 'FG_ORD_B' }));

  const first = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRSESS_A',
    gatewayOrderId: 'FG_ORD_A',
    transactionReference: 'UTR_SHARED_999',
    verifiedAmountPaise: 200003,
    currency: 'INR',
    source: 'webhook',
  });
  assert.equal(first.outcome, 'credited');

  const second = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRSESS_B',
    gatewayOrderId: 'FG_ORD_B',
    transactionReference: 'utr_shared_999',
    verifiedAmountPaise: 200003,
    currency: 'INR',
    source: 'poll',
  });
  assert.equal(second.outcome, 'duplicate');

  const summary = await store.getWalletSummary('user_alice');
  assert.equal(summary.balancePaise, 206000);
  assert.equal(summary.ledgerCount, 1);
});

test('[MOCKED POOL] Concurrent webhook + poll deliveries credit exactly once', async () => {
  const { pool } = createMockPgPool();
  const store = new NeonPaymentStore(pool);
  await store.saveSession(makeSession());

  const results = await Promise.all([
    store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRNEON00001',
      gatewayOrderId: 'FG_NEON_ORDER_1',
      transactionReference: 'UTR_RACE_777',
      verifiedAmountPaise: 200003,
      currency: 'INR',
      source: 'webhook',
    }),
    store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRNEON00001',
      gatewayOrderId: 'FG_NEON_ORDER_1',
      transactionReference: 'UTR_RACE_777',
      verifiedAmountPaise: 200003,
      currency: 'INR',
      source: 'poll',
    }),
    store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRNEON00001',
      gatewayOrderId: 'FG_NEON_ORDER_1',
      transactionReference: 'UTR_RACE_777',
      verifiedAmountPaise: 200003,
      currency: 'INR',
      source: 'webhook',
    }),
  ]);

  assert.equal(results.filter((r) => r.outcome === 'credited').length, 1);
  assert.equal(results.filter((r) => r.outcome === 'duplicate').length, 2);

  const summary = await store.getWalletSummary('user_alice');
  assert.equal(summary.balancePaise, 206000);
  assert.equal(summary.ledgerCount, 1);
});

test('[MOCKED POOL] Transaction rolls back completely on mid-transaction DB failure and webhook returns 503 for retry', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    const sharedState = createEmptyDbState();
    const failing = createMockPgPool(sharedState, { failOnUpdateWalletAccount: true });
    const failingStore = new NeonPaymentStore(failing.pool);
    await failingStore.saveSession(makeSession());

    const rawBody = Buffer.from(
      JSON.stringify({
        order_id: 'FG_NEON_ORDER_1',
        status: 'COMPLETED',
        amount: 2000.03,
        currency: 'INR',
        utr: 'UTR_RETRY_503',
      }),
      'utf8'
    );
    const req = makeMockReq({
      method: 'POST',
      headers: { 'x-famgateway-signature': sign(rawBody) },
      rawBody,
    });
    const res = makeMockRes();

    await handleFamGatewayWebhook(req, res.res, {
      store: failingStore,
      fetchImpl: mockVerifyResponse({
        status: 'COMPLETED',
        order_id: 'FG_NEON_ORDER_1',
        amount: 2000.03,
        currency: 'INR',
        utr: 'UTR_RETRY_503',
      }),
    });

    assert.equal(res.statusCode, 503);
    assert.equal(failing.stats.rollbacks, 1);
    assert.equal(failing.stats.commits, 0);

    // Confirm NOTHING persisted from failed tx
    const healthy = createMockPgPool(sharedState);
    const healthyStore = new NeonPaymentStore(healthy.pool);
    const beforeRetry = await healthyStore.getWalletSummary('user_alice');
    assert.equal(beforeRetry.balancePaise, 0);
    assert.equal(beforeRetry.ledgerCount, 0);
    assert.equal((await healthyStore.getSession('QRNEON00001'))?.status, 'pending');

    // Retry succeeds cleanly after DB recovers
    const retryReq = makeMockReq({
      method: 'POST',
      headers: { 'x-famgateway-signature': sign(rawBody) },
      rawBody,
    });
    const retryRes = makeMockRes();
    await handleFamGatewayWebhook(retryReq, retryRes.res, {
      store: healthyStore,
      fetchImpl: mockVerifyResponse({
        status: 'COMPLETED',
        order_id: 'FG_NEON_ORDER_1',
        amount: 2000.03,
        currency: 'INR',
        utr: 'UTR_RETRY_503',
      }),
    });

    assert.equal(retryRes.statusCode, 200);
    assert.equal(retryRes.jsonBody.status, 'paid');
    const afterRetry = await healthyStore.getWalletSummary('user_alice');
    assert.equal(afterRetry.balancePaise, 206000);
    assert.equal(afterRetry.ledgerCount, 1);
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('[MOCKED POOL] Wallet balance & ledger persist across brand-new NeonPaymentStore instance (simulated restart)', async () => {
  const backingDb = createEmptyDbState();
  const instance1 = new NeonPaymentStore(createMockPgPool(backingDb).pool);
  await instance1.saveSession(makeSession());
  const credit = await instance1.applyServerVerifiedCreditAtomic({
    sessionId: 'QRNEON00001',
    gatewayOrderId: 'FG_NEON_ORDER_1',
    transactionReference: 'UTR_PERSIST_01',
    verifiedAmountPaise: 200003,
    currency: 'INR',
    source: 'webhook',
  });
  assert.equal(credit.outcome, 'credited');

  // Simulate serverless cold start / server restart with a completely new store instance
  const instance2 = new NeonPaymentStore(createMockPgPool(backingDb).pool);
  const summary = await instance2.getWalletSummary('user_alice');
  assert.equal(summary.balancePaise, 206000);
  assert.equal(summary.balanceInr, 2060);
  assert.equal(summary.ledgerCount, 1);
  assert.equal(summary.ledger[0]?.transactionReference, 'UTR_PERSIST_01');
});

test('Webhook rejects invalid signature (401), handles pending/expired without crediting, and rejects duplicate replay', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    const { pool } = createMockPgPool();
    const store = new NeonPaymentStore(pool);
    await store.saveSession(makeSession());

    const rawPaid = Buffer.from(
      JSON.stringify({
        order_id: 'FG_NEON_ORDER_1',
        status: 'COMPLETED',
        amount: 2000.03,
        currency: 'INR',
        utr: 'UTR_FLOW_001',
      }),
      'utf8'
    );

    // 1. Invalid signature -> 401
    const badSigRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': 'deadbeef' }, rawBody: rawPaid }),
      badSigRes.res,
      { store }
    );
    assert.equal(badSigRes.statusCode, 401);

    // 2. Pending payment -> 200, never credits
    const rawPending = Buffer.from(
      JSON.stringify({ order_id: 'FG_NEON_ORDER_1', status: 'PENDING', amount: 2000.03, currency: 'INR' }),
      'utf8'
    );
    const pendingRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': sign(rawPending) }, rawBody: rawPending }),
      pendingRes.res,
      { store }
    );
    assert.equal(pendingRes.statusCode, 200);
    assert.equal(pendingRes.jsonBody.status, 'pending');
    assert.equal((await store.getWalletSummary('user_alice')).balancePaise, 0);

    // 3. Expired session -> never credits
    await store.saveSession(makeSession({ sessionId: 'QREXP001', externalOrderId: 'FG_EXP_1' }));
    const rawExpired = Buffer.from(
      JSON.stringify({ order_id: 'FG_EXP_1', status: 'EXPIRED', amount: 2000.03, currency: 'INR' }),
      'utf8'
    );
    const expRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': sign(rawExpired) }, rawBody: rawExpired }),
      expRes.res,
      { store }
    );
    assert.equal(expRes.statusCode, 200);
    assert.equal(expRes.jsonBody.status, 'expired');
    assert.equal((await store.getSession('QREXP001'))?.status, 'expired');

    // 4. Valid paid webhook -> credits once
    const paidRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': sign(rawPaid) }, rawBody: rawPaid }),
      paidRes.res,
      {
        store,
        fetchImpl: mockVerifyResponse({
          order_id: 'FG_NEON_ORDER_1',
          status: 'COMPLETED',
          amount: 2000.03,
          currency: 'INR',
          utr: 'UTR_FLOW_001',
        }),
      }
    );
    assert.equal(paidRes.statusCode, 200);
    assert.equal(paidRes.jsonBody.status, 'paid');

    // 5. Duplicate webhook -> 200 duplicate, still single balance credit
    const dupRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': sign(rawPaid) }, rawBody: rawPaid }),
      dupRes.res,
      { store }
    );
    assert.equal(dupRes.statusCode, 200);
    assert.equal(dupRes.jsonBody.duplicate, true);
    assert.equal((await store.getWalletSummary('user_alice')).balancePaise, 206000);
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('Production fails closed (503) when DATABASE_URL is missing, and wallet/session access enforces auth (401) and ownership (403)', async () => {
  clearRateLimitsForTests();
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevDbUrl = process.env.DATABASE_URL;
  process.env.VERCEL_ENV = 'production';
  delete process.env.DATABASE_URL;
  try {
    assert.equal(isProductionDatabaseMissing(), true);

    const cfgRes = makeMockRes();
    handlePaymentsConfig(makeMockReq({ method: 'GET' }), cfgRes.res);
    assert.equal(cfgRes.jsonBody.databaseConfigured, false);
    assert.equal(cfgRes.jsonBody.durableWalletPersistence, false);

    // Unauthorized wallet access -> 401
    const unauthWalletRes = makeMockRes();
    await handleWalletSummary(makeMockReq({ method: 'GET' }), unauthWalletRes.res, {
      verifyUser: async () => null,
    });
    assert.equal(unauthWalletRes.statusCode, 401);

    // Authenticated wallet access on Vercel prod without DATABASE_URL -> 503 fail-closed
    const missingDbWalletRes = makeMockRes();
    await handleWalletSummary(makeMockReq({ method: 'GET' }), missingDbWalletRes.res, {
      verifyUser: async () => ({ uid: 'user_alice', email: 'alice@example.com' }),
    });
    assert.equal(missingDbWalletRes.statusCode, 503);

    // Cross-user session polling -> 403
    const { pool } = createMockPgPool();
    const store = new NeonPaymentStore(pool);
    await store.saveSession(makeSession({ uid: 'user_alice' }));
    const crossUserRes = makeMockRes();
    await handleCheckQrStatus(makeMockReq({ method: 'GET' }), crossUserRes.res, 'QRNEON00001', {
      store,
      verifyUser: async () => ({ uid: 'user_mallory', email: 'mallory@example.com' }),
    });
    assert.equal(crossUserRes.statusCode, 403);
  } finally {
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  }
});
