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
      email: string | null;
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
  orderStatusHistory: Array<Record<string, unknown>>;
  supportTickets: Map<number, Record<string, unknown>>;
  childPanels: Map<string, Record<string, unknown>>;
  serviceCatalog: Map<number, Record<string, unknown>>;
  orderNotifications: Map<number, Record<string, unknown>>;
  contactInquiries: Map<number, Record<string, unknown>>;
  adminStaff: Map<string, Record<string, unknown>>;
  adminActionOtps: Map<string, Record<string, unknown>>;
  adminAuditLogs: Array<Record<string, unknown>>;
  manualAdjustments: Map<string, Record<string, unknown>>;
  businessExpenses: Array<Record<string, unknown>>;
  nextOrderId: number;
  nextHistoryId: number;
  nextTicketId: number;
  nextNotificationId: number;
  nextInquiryId: number;
  nextAuditId: number;
  nextExpenseId: number;
}

function createEmptyDbState(): MockDbState {
  return {
    walletAccounts: new Map(),
    paymentSessions: new Map(),
    walletLedger: new Map(),
    walletTransactions: new Map(),
    idempotencyKeys: new Map(),
    smmOrders: new Map(),
    orderStatusHistory: [],
    supportTickets: new Map(),
    childPanels: new Map(),
    serviceCatalog: new Map(),
    orderNotifications: new Map(),
    contactInquiries: new Map(),
    adminStaff: new Map(),
    adminActionOtps: new Map(),
    adminAuditLogs: [],
    manualAdjustments: new Map(),
    businessExpenses: [],
    nextOrderId: 100001,
    nextHistoryId: 1,
    nextTicketId: 1001,
    nextNotificationId: 1,
    nextInquiryId: 1,
    nextAuditId: 1,
    nextExpenseId: 1,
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
    orderStatusHistory: state.orderStatusHistory.map((r) => ({ ...r })),
    supportTickets: new Map(Array.from(state.supportTickets.entries()).map(([k, v]) => [k, { ...v }])),
    childPanels: new Map(Array.from(state.childPanels.entries()).map(([k, v]) => [k, { ...v }])),
    serviceCatalog: new Map(Array.from(state.serviceCatalog.entries()).map(([k, v]) => [k, { ...v }])),
    orderNotifications: new Map(Array.from(state.orderNotifications.entries()).map(([k, v]) => [k, { ...v }])),
    contactInquiries: new Map(Array.from(state.contactInquiries.entries()).map(([k, v]) => [k, { ...v }])),
    adminStaff: new Map(Array.from(state.adminStaff.entries()).map(([k, v]) => [k, { ...v }])),
    adminActionOtps: new Map(Array.from(state.adminActionOtps.entries()).map(([k, v]) => [k, { ...v }])),
    adminAuditLogs: state.adminAuditLogs.map((r) => ({ ...r })),
    manualAdjustments: new Map(Array.from(state.manualAdjustments.entries()).map(([k, v]) => [k, { ...v }])),
    businessExpenses: state.businessExpenses.map((r) => ({ ...r })),
    nextOrderId: state.nextOrderId,
    nextHistoryId: state.nextHistoryId,
    nextTicketId: state.nextTicketId,
    nextNotificationId: state.nextNotificationId,
    nextInquiryId: state.nextInquiryId,
    nextAuditId: state.nextAuditId,
    nextExpenseId: state.nextExpenseId,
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

    if (
      sql.includes('FROM payment_sessions') &&
      (sql.includes("WHERE uid = $1 AND status <> 'paid'") ||
        sql.includes("WHERE uid = $1 AND status NOT IN ('paid', 'cancelled')"))
    ) {
      const uid = String(values[0]);
      const limit = Number(values[1] ?? 5);
      const rows = Array.from(db.paymentSessions.values())
        .filter((r) => r.uid === uid && r.status !== 'paid' && r.status !== 'cancelled')
        .sort((a, b) => new Date(b.created_at as Date).getTime() - new Date(a.created_at as Date).getTime())
        .slice(0, limit)
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes('SELECT session_id, status, external_order_id, amount_paise') && sql.includes('FROM payment_sessions')) {
      const row = db.paymentSessions.get(String(values[0]));
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (sql.startsWith('UPDATE payment_sessions') && sql.includes("SET status = 'expired'")) {
      const row = db.paymentSessions.get(String(values[0]));
      if (row && row.status === 'pending') {
        row.status = 'expired';
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('UPDATE payment_sessions') && sql.includes("SET status = 'cancelled'")) {
      const row = db.paymentSessions.get(String(values[0]));
      if (row && row.status !== 'paid' && row.status !== 'cancelled') {
        row.status = 'cancelled';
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
        const email = values[1] == null ? null : String(values[1]);
        const keyHash = String(values[2]);
        const existing = db.walletAccounts.get(uid);
        if (existing) {
          existing.api_key_hash = keyHash;
          if (email) existing.email = email;
          existing.updated_at = new Date();
        } else {
          db.walletAccounts.set(uid, {
            uid,
            email,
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
          email: null,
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
      let session_id: string;
      let payment_ref: unknown;
      let credited_at: unknown;
      if (sql.includes('COALESCE(payment_ref, $1)')) {
        payment_ref = values[0];
        credited_at = values[1];
        session_id = String(values[2]);
      } else {
        session_id = String(values[0]);
        payment_ref = values[1];
        credited_at = values[2];
      }
      let row = db.paymentSessions.get(String(session_id));
      if (!row) {
        for (const s of db.paymentSessions.values()) {
          if (s.external_order_id === String(session_id) || s.session_id === String(session_id)) {
            row = s;
            break;
          }
        }
      }
      if (!row || row.status === 'paid') {
        return { rows: [], rowCount: 0 };
      }
      row.status = 'paid';
      row.payment_ref = String(payment_ref);
      row.credited_at = credited_at;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE wallet_accounts') && sql.includes('SET balance_paise = $2')) {
      const uid = String(values[0]);
      const acct = db.walletAccounts.get(uid);
      if (!acct) throw new Error('wallet_accounts row missing');
      acct.balance_paise = BigInt(String(values[1]));
      acct.updated_at = values[2] as Date;
      return { rows: [{ balance_paise: acct.balance_paise.toString() }], rowCount: 1 };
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

    if (sql.includes('AS total_deposited_paise FROM wallet_ledger')) {
      let dep = 0n;
      for (const l of db.walletLedger.values()) {
        if (l.uid === String(values[0])) dep += BigInt(String(l.verified_amount_paise));
      }
      return { rows: [{ total_deposited_paise: dep.toString() }], rowCount: 1 };
    }

    if (sql.includes('FROM wallet_ledger WHERE uid = $1')) {
      if (options?.failOnRead) throw new Error('simulated postgres read error');
      const rows = Array.from(db.walletLedger.values())
        .filter((r) => r.uid === String(values[0]))
        .sort((a, b) => new Date(b.verified_at as Date).getTime() - new Date(a.verified_at as Date).getTime())
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes('FROM wallet_transactions WHERE uid = $1')) {
      const rows = Array.from(db.walletTransactions.values())
        .filter((r) => r.uid === String(values[0]))
        .sort((a, b) => new Date(b.created_at as Date).getTime() - new Date(a.created_at as Date).getTime())
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('INSERT INTO smm_orders')) {
      const orderId = db.nextOrderId++;
      const [
        uid, service_id, service_name, platform, target_link,
        quantity, charge_paise, drip_runs, drip_interval_minutes,
        refill_allowed, provider_name, provider_currency, exchange_rate_to_inr,
        provider_cost_raw, provider_service_id, provider_cost_paise, profit_paise,
        estimated_completion, now,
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
        completed_quantity: 0,
        status: 'Pending',
        drip_runs: drip_runs ?? null,
        drip_interval_minutes: drip_interval_minutes ?? null,
        refill_requested: false,
        refill_allowed: Boolean(refill_allowed),
        cancel_allowed: false,
        provider_name: String(provider_name ?? 'manual'),
        provider_currency: String(provider_currency ?? 'INR'),
        exchange_rate_to_inr: Number(exchange_rate_to_inr ?? 1),
        provider_cost_raw: Number(provider_cost_raw ?? 0),
        provider_service_id: provider_service_id != null ? Number(provider_service_id) : null,
        provider_order_id: null,
        dispatch_status: 'pending_dispatch',
        provider_cost_paise: String(provider_cost_paise ?? 0),
        profit_paise: String(profit_paise ?? charge_paise),
        failure_reason: null,
        estimated_completion: estimated_completion ?? null,
        provider_raw_status: null,
        last_sync_error: null,
        sync_attempts: 0,
        last_synced_at: null,
        created_at: now,
        updated_at: now,
      };
      db.smmOrders.set(orderId, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO order_status_history')) {
      const id = db.nextHistoryId++;
      let previous_status: string | null = null;
      let next_status = '';
      let source = 'admin_update';
      let note = '';
      let created_at: unknown = new Date();
      const order_id = Number(values[0]);
      if (sql.includes("'customer_order'") && sql.includes("'Pending'")) {
        previous_status = null;
        next_status = 'Pending';
        source = 'customer_order';
        note = String(values[1] ?? '');
        created_at = values[2] ?? new Date();
      } else if (sql.includes("'customer_order'")) {
        previous_status = null;
        next_status = String(values[1] ?? '');
        source = 'customer_order';
        note = 'Customer requested refill.';
        created_at = new Date();
      } else if (sql.includes("'provider_dispatch'") && sql.includes("'In Progress'")) {
        previous_status = 'Pending';
        next_status = 'In Progress';
        source = 'provider_dispatch';
        note = 'Order dispatched to upstream provider.';
        created_at = values[1] ?? new Date();
      } else if (sql.includes("'provider_dispatch'") && sql.includes("'Failed'")) {
        previous_status = values[1] == null ? null : String(values[1]);
        next_status = 'Failed';
        source = 'provider_dispatch';
        note = String(values[2] ?? '');
        created_at = values[3] ?? new Date();
      } else if (sql.includes("'admin_update'")) {
        previous_status = values[1] == null ? null : String(values[1]);
        next_status = String(values[2] ?? '');
        source = 'admin_update';
        note = String(values[3] ?? '');
        created_at = values[4] ?? new Date();
      } else {
        previous_status = values[1] == null ? null : String(values[1]);
        next_status = String(values[2] ?? '');
        source = String(values[3] ?? 'provider_sync');
        note = String(values[4] ?? '');
        created_at = values[5] ?? new Date();
      }
      const row = { history_id: id, order_id, previous_status, next_status, source, note, created_at };
      db.orderStatusHistory.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM order_status_history WHERE order_id = $1')) {
      const orderId = Number(values[0]);
      const rows = db.orderStatusHistory
        .filter((h) => Number(h.order_id) === orderId)
        .map((h) => ({ ...h }));
      return { rows, rowCount: rows.length };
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

    if (sql.includes('FROM smm_orders WHERE order_id = ANY($1::bigint[])')) {
      const ids = Array.isArray(values[0]) ? (values[0] as unknown[]).map(Number) : [];
      const rows = ids
        .map((id) => db.smmOrders.get(id))
        .filter((r): r is Record<string, unknown> => Boolean(r))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes('FROM smm_orders WHERE order_id = $1') && !sql.includes('uid =')) {
      const row = db.smmOrders.get(Number(values[0]));
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (sql.includes('FROM smm_orders WHERE provider_order_id IS NOT NULL')) {
      const limit = Number(values[0] ?? 50);
      const rows = Array.from(db.smmOrders.values())
        .filter(
          (r) =>
            r.provider_order_id != null &&
            r.status !== 'Completed' &&
            r.status !== 'Cancelled' &&
            r.status !== 'Failed'
        )
        .slice(0, limit)
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes('FROM smm_orders ORDER BY order_id DESC')) {
      const limit = Number(values[0] ?? 200);
      const rows = Array.from(db.smmOrders.values())
        .sort((a, b) => Number(b.order_id) - Number(a.order_id))
        .slice(0, limit)
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('UPDATE smm_orders') && sql.includes("dispatch_status = 'dispatch_failed'")) {
      const [orderId, reason, now] = values;
      const row = db.smmOrders.get(Number(orderId));
      if (!row || row.status === 'Failed' || row.status === 'Cancelled') return { rows: [], rowCount: 0 };
      row.status = 'Failed';
      row.dispatch_status = 'dispatch_failed';
      row.cancel_allowed = false;
      row.failure_reason = String(reason);
      row.last_synced_at = now;
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE smm_orders') && sql.includes('SET last_sync_error = $2')) {
      const [orderId, errMsg] = values;
      const row = db.smmOrders.get(Number(orderId));
      if (!row) return { rows: [], rowCount: 0 };
      row.last_sync_error = String(errMsg);
      row.sync_attempts = Number(row.sync_attempts ?? 0) + 1;
      row.last_synced_at = new Date();
      row.updated_at = new Date();
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE smm_orders') && sql.includes('SET dispatch_status = $2')) {
      const [
        orderId,
        dispatchStatus,
        providerName,
        providerServiceId,
        providerOrderId,
        providerCostPaise,
        failureReason,
        now,
      ] = values;
      const row = db.smmOrders.get(Number(orderId));
      if (!row) return { rows: [], rowCount: 0 };
      row.dispatch_status = String(dispatchStatus);
      if (providerName != null) row.provider_name = String(providerName);
      if (providerServiceId != null) row.provider_service_id = Number(providerServiceId);
      if (providerOrderId != null) row.provider_order_id = String(providerOrderId);
      if (providerCostPaise != null) {
        row.provider_cost_paise = String(providerCostPaise);
      }
      row.profit_paise = String(BigInt(String(row.charge_paise)) - BigInt(String(row.provider_cost_paise ?? 0)));
      row.failure_reason = failureReason ?? null;
      if (dispatchStatus === 'dispatched' && row.status === 'Pending') row.status = 'In Progress';
      row.last_synced_at = now;
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE smm_orders SET last_synced_at = $2')) {
      const [orderId, now] = values;
      const row = db.smmOrders.get(Number(orderId));
      if (!row) return { rows: [], rowCount: 0 };
      row.last_synced_at = now;
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE smm_orders') && sql.includes("SET status = $2, dispatch_status = 'synced'")) {
      const [
        orderId, status, startCount, remains, completedQty, costPaise, profitPaise,
        providerCurrency, exchangeRateToInr, providerCostRaw, providerRawStatus, now,
      ] = values;
      const row = db.smmOrders.get(Number(orderId));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = String(status);
      row.dispatch_status = 'synced';
      row.start_count = Number(startCount);
      row.remains = Number(remains);
      row.completed_quantity = Number(completedQty);
      row.cancel_allowed = false;
      row.provider_cost_paise = String(costPaise);
      row.profit_paise = String(profitPaise);
      if (providerCurrency != null) row.provider_currency = String(providerCurrency);
      if (exchangeRateToInr != null) row.exchange_rate_to_inr = Number(exchangeRateToInr);
      if (providerCostRaw != null) row.provider_cost_raw = Number(providerCostRaw);
      if (providerRawStatus != null) row.provider_raw_status = String(providerRawStatus);
      row.last_sync_error = null;
      row.sync_attempts = Number(row.sync_attempts ?? 0) + 1;
      row.last_synced_at = now;
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE smm_orders') && sql.includes('SET status = COALESCE($2, status)')) {
      const [
        orderId,
        status,
        dispatchStatus,
        hasProviderOrderId,
        providerOrderId,
        providerCostPaise,
        hasFailureReason,
        failureReason,
        now,
      ] = values;
      const row = db.smmOrders.get(Number(orderId));
      if (!row) return { rows: [], rowCount: 0 };
      if (status != null) row.status = String(status);
      if (dispatchStatus != null) row.dispatch_status = String(dispatchStatus);
      if (hasProviderOrderId) row.provider_order_id = providerOrderId ?? null;
      if (providerCostPaise != null) row.provider_cost_paise = String(providerCostPaise);
      row.profit_paise = String(BigInt(String(row.charge_paise)) - BigInt(String(row.provider_cost_paise ?? 0)));
      if (hasFailureReason) row.failure_reason = failureReason ?? null;
      if (status === 'Completed') {
        row.remains = 0;
        row.completed_quantity = Number(row.quantity);
      }
      row.cancel_allowed = false;
      row.last_synced_at = now;
      row.updated_at = now;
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
      const [tx_id, uid, txOrDelta, maybeDelta, maybeBal, maybeRef, maybeDesc, maybeIdemOrCreated, maybeCreated] = values;
      let tx_type = 'order_debit';
      let delta_paise = maybeDelta;
      let balance_after_paise = maybeBal;
      let reference_id = maybeRef;
      let description = maybeDesc;
      let idempotency_key: string | null = null;
      let created_at = maybeIdemOrCreated;

      if (sql.includes('$1, $2, $3, $4, $5, $6, $7, $8, $9')) {
        tx_type = String(txOrDelta);
        idempotency_key = maybeIdemOrCreated == null ? null : String(maybeIdemOrCreated);
        created_at = maybeCreated;
      } else if (sql.includes('$1, $2, $3, $4, $5, $6, $7, $8')) {
        tx_type = String(txOrDelta);
      } else {
        tx_type = sql.includes("'order_debit'") ? 'order_debit' : 'child_panel_debit';
        delta_paise = txOrDelta;
        balance_after_paise = maybeDelta;
        reference_id = maybeBal;
        description = maybeRef;
        created_at = maybeDesc;
      }
      if (idempotency_key) {
        for (const existing of db.walletTransactions.values()) {
          if (existing.idempotency_key === idempotency_key) {
            throw pgUniqueError('duplicate wallet_transactions.idempotency_key');
          }
        }
      }
      db.walletTransactions.set(String(tx_id), {
        tx_id: String(tx_id),
        uid: String(uid),
        tx_type,
        delta_paise: String(delta_paise),
        balance_after_paise: String(balance_after_paise),
        reference_id: String(reference_id),
        description: String(description),
        idempotency_key,
        created_at,
      });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO manual_adjustments')) {
      const [
        adjustment_id, idempotency_key, uid, order_id, ticket_id,
        delta_paise, reason, actor_email, tx_id, created_at,
      ] = values;
      for (const existing of db.manualAdjustments.values()) {
        if (existing.idempotency_key === String(idempotency_key)) {
          throw pgUniqueError('duplicate manual_adjustments.idempotency_key');
        }
      }
      const row = {
        adjustment_id: String(adjustment_id),
        idempotency_key: String(idempotency_key),
        uid: String(uid),
        order_id: order_id == null ? null : Number(order_id),
        ticket_id: ticket_id == null ? null : Number(ticket_id),
        delta_paise: String(delta_paise),
        reason: String(reason),
        actor_email: String(actor_email),
        tx_id: String(tx_id),
        created_at,
      };
      db.manualAdjustments.set(String(adjustment_id), row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM manual_adjustments WHERE idempotency_key = $1')) {
      const key = String(values[0]);
      for (const row of db.manualAdjustments.values()) {
        if (row.idempotency_key === key) return { rows: [{ ...row }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('FROM manual_adjustments ORDER BY created_at DESC')) {
      const limit = Number(values[0] ?? 100);
      const rows = Array.from(db.manualAdjustments.values())
        .sort((a, b) => new Date(b.created_at as Date).getTime() - new Date(a.created_at as Date).getTime())
        .slice(0, limit)
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('INSERT INTO business_expenses')) {
      const [category, amount_paise, description, reference_id, recorded_by] = values;
      const row = {
        expense_id: db.nextExpenseId++,
        category: String(category),
        amount_paise: String(amount_paise),
        description: String(description),
        reference_id: reference_id == null ? null : String(reference_id),
        recorded_by: String(recorded_by),
        created_at: new Date(),
      };
      db.businessExpenses.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM business_expenses ORDER BY created_at DESC')) {
      const limit = Number(values[0] ?? 100);
      const rows = [...db.businessExpenses].reverse().slice(0, limit).map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('INSERT INTO order_notifications')) {
      const id = db.nextNotificationId++;
      const uid = String(values[0]);
      const order_id: number | null = values[1] != null ? Number(values[1]) : null;
      const message = String(values[2] ?? '');
      const created_at = (values[3] as Date) ?? new Date();
      let kind = 'order_completed';
      for (const k of [
        'order_failed',
        'order_partial',
        'order_cancelled',
        'manual_adjustment',
        'ticket_replied',
        'order_completed',
      ]) {
        if (sql.includes(`'${k}'`)) {
          kind = k;
          break;
        }
      }
      const row = { notification_id: id, uid, order_id, kind, message, is_read: false, created_at };
      db.orderNotifications.set(id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM order_notifications WHERE uid = $1')) {
      const rows = Array.from(db.orderNotifications.values())
        .filter((r) => r.uid === String(values[0]))
        .sort((a, b) => new Date(b.created_at as Date).getTime() - new Date(a.created_at as Date).getTime())
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('UPDATE order_notifications')) {
      const uid = String(values[0]);
      const ids = Array.isArray(values[1]) ? new Set((values[1] as number[]).map(Number)) : null;
      for (const row of db.orderNotifications.values()) {
        if (row.uid === uid && (!ids || ids.has(Number(row.notification_id)))) {
          row.is_read = true;
        }
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('DELETE FROM service_catalog')) {
      for (const [id, row] of Array.from(db.serviceCatalog.entries())) {
        if (
          row.platform === 'YouTube' ||
          row.platform === 'Website Traffic' ||
          [1526, 2071, 9001, 1137].includes(id)
        ) {
          db.serviceCatalog.delete(id);
        }
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('COUNT(*)::int AS cnt FROM service_catalog')) {
      return { rows: [{ cnt: db.serviceCatalog.size }], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO service_catalog')) {
      const [
        service_id,
        provider_service_id,
        provider_name,
        provider_currency,
        platform,
        category,
        name,
        service_type,
        service_kind,
        provider_rate_per_1k_paise,
        customer_rate_per_1k_paise,
        markup_percent,
        min_qty,
        max_qty,
        avg_time,
        start_time,
        speed,
        refill_allowed,
        refill_label,
        cancel_allowed,
        drop_rate,
        description,
        is_active,
      ] = values;
      const id = Number(service_id);
      if (sql.includes('ON CONFLICT (service_id) DO NOTHING') && db.serviceCatalog.has(id)) {
        return { rows: [], rowCount: 0 };
      }
      const row: Record<string, unknown> = {
        service_id: id,
        provider_service_id: provider_service_id != null ? Number(provider_service_id) : null,
        provider_name: String(provider_name ?? 'luvsmm'),
        provider_currency: String(provider_currency ?? 'USD'),
        platform: String(platform),
        category: String(category),
        name: String(name),
        service_type: String(service_type),
        service_kind: String(service_kind),
        provider_rate_per_1k_paise: String(provider_rate_per_1k_paise),
        customer_rate_per_1k_paise: String(customer_rate_per_1k_paise),
        markup_percent: Number(markup_percent),
        min_qty: Number(min_qty),
        max_qty: Number(max_qty),
        avg_time: String(avg_time),
        start_time: String(start_time),
        speed: String(speed),
        refill_allowed: Boolean(refill_allowed),
        refill_label: String(refill_label),
        cancel_allowed: Boolean(cancel_allowed),
        drop_rate: String(drop_rate),
        description: String(description),
        is_active: Boolean(is_active),
        updated_at: new Date(),
      };
      if (sql.includes('ON CONFLICT (service_id) DO UPDATE SET') && db.serviceCatalog.has(id)) {
        const existing = db.serviceCatalog.get(id)!;
        Object.assign(existing, row);
        return { rows: [{ ...existing }], rowCount: 1 };
      }
      db.serviceCatalog.set(id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM service_catalog WHERE service_id = $1')) {
      const id = Number(values[0]);
      if ([1526, 2071, 9001, 1137].includes(id)) {
        return { rows: [], rowCount: 0 };
      }
      const row = db.serviceCatalog.get(id);
      if (row && (row.platform === 'YouTube' || row.platform === 'Website Traffic')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (sql.includes('FROM service_catalog')) {
      const activeOnly = sql.includes('WHERE is_active = TRUE');
      const rows = Array.from(db.serviceCatalog.values())
        .filter((r) => {
          if (
            r.platform === 'YouTube' ||
            r.platform === 'Website Traffic' ||
            [1526, 2071, 9001, 1137].includes(Number(r.service_id))
          ) {
            return false;
          }
          return !activeOnly || (Boolean(r.is_active) && (r.service_kind === 'ad_campaign' || r.service_kind === 'traffic'));
        })
        .sort((a, b) => Number(a.service_id) - Number(b.service_id))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('ALTER TABLE support_tickets')) {
      return { rows: [], rowCount: 0 };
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
        locked_at: null,
        closed_by: null,
        customer_seen_closed_at: null,
        customer_deleted_at: null,
        messages_json: JSON.parse(String(messagesJson)),
        internal_notes_json: [],
        updated_at: now,
      };
      db.supportTickets.set(ticketId, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM support_tickets') && sql.includes('WHERE ticket_id = $1 AND uid = $2')) {
      const row = db.supportTickets.get(Number(values[0]));
      if (!row || row.uid !== String(values[1])) return { rows: [], rowCount: 0 };
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM support_tickets') && sql.includes('WHERE ticket_id = $1 LIMIT 1')) {
      const row = db.supportTickets.get(Number(values[0]));
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (sql.includes('FROM support_tickets') && sql.includes('WHERE uid = $1')) {
      const excludeDeleted = sql.includes('customer_deleted_at IS NULL');
      const rows = Array.from(db.supportTickets.values())
        .filter((r) => r.uid === String(values[0]) && (!excludeDeleted || r.customer_deleted_at == null))
        .sort((a, b) => Number(b.ticket_id) - Number(a.ticket_id))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes('FROM support_tickets ORDER BY updated_at DESC')) {
      const rows = Array.from(db.supportTickets.values())
        .sort((a, b) => new Date(b.updated_at as Date).getTime() - new Date(a.updated_at as Date).getTime())
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('DELETE FROM support_tickets') && sql.includes('WHERE ticket_id = $1')) {
      const ticketId = Number(values[0]);
      const existed = db.supportTickets.get(ticketId);
      if (!existed) return { rows: [], rowCount: 0 };
      db.supportTickets.delete(ticketId);
      return { rows: [{ ticket_id: ticketId }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE support_tickets') && sql.includes('customer_seen_closed_at IS NOT NULL') && sql.includes('customer_deleted_at IS NULL')) {
      const [uid, now] = values;
      let count = 0;
      for (const row of db.supportTickets.values()) {
        if (row.uid === String(uid) && row.status === 'Closed' && row.customer_seen_closed_at != null && row.customer_deleted_at == null) {
          row.customer_deleted_at = now;
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }

    if (sql.startsWith('UPDATE support_tickets') && sql.includes('ticket_id = ANY($2::bigint[])')) {
      const [uid, ticketIds, now] = values;
      const idSet = new Set((Array.isArray(ticketIds) ? ticketIds : []).map((n) => Number(n)));
      let count = 0;
      for (const row of db.supportTickets.values()) {
        if (row.uid === String(uid) && idSet.has(Number(row.ticket_id)) && row.status === 'Closed' && row.customer_deleted_at == null) {
          row.customer_seen_closed_at = row.customer_seen_closed_at ?? now;
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }

    if (sql.startsWith('UPDATE support_tickets') && sql.includes('SET customer_seen_closed_at') && sql.includes('WHERE uid = $2 AND ticket_id = $1')) {
      const [ticketId, uid, now] = values;
      const row = db.supportTickets.get(Number(ticketId));
      if (!row || row.uid !== String(uid) || row.status !== 'Closed') {
        return { rows: [], rowCount: 0 };
      }
      row.customer_seen_closed_at = row.customer_seen_closed_at ?? now;
      row.customer_deleted_at = row.customer_deleted_at ?? now;
      return { rows: [{ ticket_id: row.ticket_id }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE support_tickets') && sql.includes('internal_notes_json = COALESCE')) {
      const [ticketId, noteJson, now] = values;
      const row = db.supportTickets.get(Number(ticketId));
      if (!row) return { rows: [], rowCount: 0 };
      const prevNotes = Array.isArray(row.internal_notes_json) ? row.internal_notes_json : [];
      const added = JSON.parse(String(noteJson)) as unknown[];
      row.internal_notes_json = [...prevNotes, ...added];
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE support_tickets') && sql.includes('WHERE uid = $2 AND ticket_id = $1')) {
      const [ticketId, uid, now] = values;
      const row = db.supportTickets.get(Number(ticketId));
      if (!row || row.uid !== String(uid) || row.customer_deleted_at != null) {
        return { rows: [], rowCount: 0 };
      }
      row.status = 'Closed';
      row.locked_at = row.locked_at ?? now;
      row.closed_by = row.closed_by ?? 'customer';
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE support_tickets') && sql.includes('WHERE ticket_id = $1 AND uid = $2')) {
      const [ticketId, uid, now, msgJson] = values;
      const row = db.supportTickets.get(Number(ticketId));
      if (!row || row.uid !== String(uid) || row.customer_deleted_at != null || row.status === 'Closed' || row.locked_at != null) {
        return { rows: [], rowCount: 0 };
      }
      const prevMsgs = Array.isArray(row.messages_json) ? row.messages_json : [];
      const added = JSON.parse(String(msgJson)) as unknown[];
      row.messages_json = [...prevMsgs, ...added];
      row.status = 'Open';
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE support_tickets') && sql.includes("closed_by = COALESCE(closed_by, 'admin')") && sql.includes('WHERE ticket_id = $1') && !sql.includes('messages_json =')) {
      const [ticketId, now] = values;
      const row = db.supportTickets.get(Number(ticketId));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = 'Closed';
      row.locked_at = row.locked_at ?? now;
      row.closed_by = row.closed_by ?? 'admin';
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE support_tickets') && sql.includes('WHERE ticket_id = $1')) {
      const [ticketId, nextStatus, now, msgJson, isClosing] = values;
      const row = db.supportTickets.get(Number(ticketId));
      if (!row || row.status === 'Closed' || row.locked_at != null) return { rows: [], rowCount: 0 };
      const prevMsgs = Array.isArray(row.messages_json) ? row.messages_json : [];
      const added = JSON.parse(String(msgJson)) as unknown[];
      row.messages_json = [...prevMsgs, ...added];
      row.status = String(nextStatus);
      if (Boolean(isClosing) || String(nextStatus) === 'Closed') {
        row.locked_at = row.locked_at ?? now;
        row.closed_by = row.closed_by ?? 'admin';
      }
      row.updated_at = now;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO contact_inquiries')) {
      const inquiry_id = db.nextInquiryId++;
      const [name, email, message, uid, now] = values;
      const row = {
        inquiry_id,
        name: String(name),
        email: String(email),
        message: String(message),
        uid: uid ?? null,
        status: 'New',
        admin_note: null,
        created_at: now,
        updated_at: now,
      };
      db.contactInquiries.set(inquiry_id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('FROM contact_inquiries ORDER BY created_at DESC')) {
      const rows = Array.from(db.contactInquiries.values())
        .sort((a, b) => new Date(b.created_at as Date).getTime() - new Date(a.created_at as Date).getTime())
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('UPDATE contact_inquiries')) {
      const [inquiryId, status, adminNote] = values;
      const row = db.contactInquiries.get(Number(inquiryId));
      if (!row) return { rows: [], rowCount: 0 };
      if (status != null) row.status = String(status);
      if (adminNote != null) row.admin_note = String(adminNote);
      row.updated_at = new Date();
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('ALTER TABLE admin_staff ADD COLUMN IF NOT EXISTS')) {
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('FROM admin_staff WHERE email = $1')) {
      const row = db.adminStaff.get(String(values[0]));
      return {
        rows: row
          ? [
              {
                active: row.active,
                otp_email: row.otp_email ?? null,
                permissions_json: row.permissions_json ?? null,
              },
            ]
          : [],
        rowCount: row ? 1 : 0,
      };
    }

    if (sql.includes('FROM admin_staff ORDER BY created_at ASC')) {
      const rows = Array.from(db.adminStaff.values()).map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('INSERT INTO admin_staff') && sql.includes('ON CONFLICT (email) DO NOTHING')) {
      const [email, role, active, permissionsJson, addedBy] = values;
      const key = String(email);
      if (!db.adminStaff.has(key)) {
        const row = {
          email: key,
          role: String(role),
          active: Boolean(active),
          otp_email: null,
          permissions_json: permissionsJson ? JSON.parse(String(permissionsJson)) : null,
          added_by: String(addedBy),
          created_at: new Date(),
        };
        db.adminStaff.set(key, row);
        return { rows: [{ ...row }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('INSERT INTO admin_staff')) {
      const [email, role, active, otpEmail, permissionsJson, addedBy, otpEmailProvided, permissionsProvided] = values;
      const existing = db.adminStaff.get(String(email));
      const row = {
        email: String(email),
        role: String(role),
        active: Boolean(active),
        otp_email: otpEmailProvided ? (otpEmail ? String(otpEmail) : null) : (existing?.otp_email ?? null),
        permissions_json: permissionsProvided
          ? permissionsJson
            ? JSON.parse(String(permissionsJson))
            : null
          : (existing?.permissions_json ?? null),
        added_by: String(addedBy),
        created_at: existing?.created_at ?? new Date(),
      };
      db.adminStaff.set(String(email), row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (sql.includes('CREATE TABLE IF NOT EXISTS admin_action_otps') || sql.includes('idx_admin_action_otps_actor_action')) {
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('UPDATE admin_action_otps') && sql.includes('SET consumed_at = NOW()') && sql.includes('WHERE actor_email = $1')) {
      const [actorEmail, purpose, actionHash] = values;
      const now = new Date();
      for (const row of db.adminActionOtps.values()) {
        if (
          row.actor_email === String(actorEmail) &&
          row.purpose === String(purpose) &&
          row.action_hash === String(actionHash) &&
          row.consumed_at === null
        ) {
          row.consumed_at = now;
        }
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('INSERT INTO admin_action_otps')) {
      const [challengeId, actorEmail, purpose, actionHash, actionSummary, codeHash, maxAttempts, expiresAt] = values;
      db.adminActionOtps.set(String(challengeId), {
        challenge_id: String(challengeId),
        actor_email: String(actorEmail),
        purpose: String(purpose),
        action_hash: String(actionHash),
        action_summary: String(actionSummary),
        code_hash: String(codeHash),
        attempts: 0,
        max_attempts: Number(maxAttempts),
        expires_at: new Date(String(expiresAt)),
        consumed_at: null,
        created_at: new Date(),
      });
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes('FROM admin_action_otps') && sql.includes('WHERE actor_email = $1')) {
      const [actorEmail, purpose, actionHash] = values;
      let latest: Date | null = null;
      for (const row of db.adminActionOtps.values()) {
        if (
          row.actor_email === String(actorEmail) &&
          row.purpose === String(purpose) &&
          row.action_hash === String(actionHash)
        ) {
          const dt = row.created_at as Date;
          if (!latest || dt.getTime() > latest.getTime()) latest = dt;
        }
      }
      return { rows: latest ? [{ created_at: latest }] : [], rowCount: latest ? 1 : 0 };
    }

    if (sql.includes('FROM admin_action_otps') && sql.includes('WHERE challenge_id = $1')) {
      const row = db.adminActionOtps.get(String(values[0]));
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (sql.includes('UPDATE admin_action_otps') && sql.includes('SET attempts = $2')) {
      const row = db.adminActionOtps.get(String(values[0]));
      if (row) row.attempts = Number(values[1]);
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (sql.includes('UPDATE admin_action_otps') && sql.includes('SET consumed_at = NOW()') && sql.includes('WHERE challenge_id = $1')) {
      const row = db.adminActionOtps.get(String(values[0]));
      if (row) row.consumed_at = new Date();
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (sql.startsWith('INSERT INTO admin_audit_logs')) {
      let actorEmail = String(values[0]);
      let action = String(values[1]);
      let targetType = '';
      let targetId = '';
      let detailsJson = '{}';
      if (sql.includes("'manual_adjustment'")) {
        targetType = 'manual_adjustment';
        targetId = String(values[2]);
        detailsJson = String(values[3]);
      } else {
        targetType = String(values[2]);
        targetId = String(values[3]);
        detailsJson = String(values[4]);
      }
      const row = {
        audit_id: db.nextAuditId++,
        actor_email: actorEmail,
        action,
        target_type: targetType,
        target_id: targetId,
        details_json: JSON.parse(detailsJson),
        created_at: new Date(),
      };
      db.adminAuditLogs.push(row);
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes('FROM admin_audit_logs')) {
      const rows = [...db.adminAuditLogs].reverse().slice(0, Number(values[0] ?? 100));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes('AS liability_paise')) {
      let liability = 0n;
      let spending = 0n;
      for (const a of db.walletAccounts.values()) {
        liability += a.balance_paise;
        spending += a.spent_paise;
      }
      return {
        rows: [{ total_users: db.walletAccounts.size, liability_paise: liability.toString(), spending_paise: spending.toString() }],
        rowCount: 1,
      };
    }

    if (sql.includes('AS deposits_paise')) {
      let dep = 0n;
      let bonuses = 0n;
      for (const l of db.walletLedger.values()) {
        dep += BigInt(String(l.verified_amount_paise));
        bonuses += BigInt(String(l.bonus_paise ?? 0));
      }
      return { rows: [{ deposits_paise: dep.toString(), bonuses_paise: bonuses.toString() }], rowCount: 1 };
    }

    if (sql.includes('AS pending_orders')) {
      let pending = 0;
      let failed = 0;
      let rev = 0n;
      let cost = 0n;
      for (const o of db.smmOrders.values()) {
        if (o.status === 'Pending' || o.status === 'In Progress' || o.status === 'Processing') pending++;
        if (o.status === 'Failed') failed++;
        rev += BigInt(String(o.charge_paise));
        cost += BigInt(String(o.provider_cost_paise ?? 0));
      }
      return {
        rows: [
          {
            total_orders: db.smmOrders.size,
            pending_orders: pending,
            failed_orders: failed,
            revenue_paise: rev.toString(),
            cost_paise: cost.toString(),
          },
        ],
        rowCount: 1,
      };
    }

    if (sql.includes('AS credits_paise') && sql.includes('FROM manual_adjustments')) {
      let credits = 0n;
      let debits = 0n;
      for (const a of db.manualAdjustments.values()) {
        const d = BigInt(String(a.delta_paise));
        if (d > 0n) credits += d;
        else debits += -d;
      }
      return { rows: [{ credits_paise: credits.toString(), debits_paise: debits.toString() }], rowCount: 1 };
    }

    if (sql.includes('AS gateway_fees_paise') && sql.includes('FROM business_expenses')) {
      let gw = 0n;
      let topup = 0n;
      let other = 0n;
      for (const e of db.businessExpenses) {
        const amt = BigInt(String(e.amount_paise));
        if (e.category === 'gateway_fee') gw += amt;
        else if (e.category === 'provider_topup') topup += amt;
        else other += amt;
      }
      return {
        rows: [{ gateway_fees_paise: gw.toString(), provider_topups_paise: topup.toString(), other_expenses_paise: other.toString() }],
        rowCount: 1,
      };
    }

    if (sql.includes('AS open_tickets FROM support_tickets')) {
      const open = Array.from(db.supportTickets.values()).filter((t) => t.status === 'Open' || t.status === 'Under Review').length;
      return { rows: [{ open_tickets: open }], rowCount: 1 };
    }

    if (sql.includes('AS new_inquiries FROM contact_inquiries')) {
      const cnt = Array.from(db.contactInquiries.values()).filter((i) => i.status === 'New').length;
      return { rows: [{ new_inquiries: cnt }], rowCount: 1 };
    }

    if (sql.includes('AS unpaid_qr_sessions FROM payment_sessions')) {
      const cnt = Array.from(db.paymentSessions.values()).filter(
        (s) => s.status !== 'paid' && s.status !== 'cancelled'
      ).length;
      return { rows: [{ unpaid_qr_sessions: cnt }], rowCount: 1 };
    }

    if (sql.includes('FROM wallet_accounts wa')) {
      const rows = Array.from(db.walletAccounts.values()).map((wa) => {
        const sess = Array.from(db.paymentSessions.values()).find((s) => s.uid === wa.uid);
        const ledgerCount = Array.from(db.walletLedger.values()).filter((l) => l.uid === wa.uid).length;
        return {
          uid: wa.uid,
          balance_paise: wa.balance_paise.toString(),
          spent_paise: wa.spent_paise.toString(),
          total_orders: wa.total_orders,
          created_at: wa.created_at,
          updated_at: wa.updated_at,
          email: sess?.email ?? null,
          ledger_count: ledgerCount,
        };
      });
      return { rows, rowCount: rows.length };
    }

    if (sql.includes('FROM payment_sessions ORDER BY created_at DESC')) {
      return { rows: Array.from(db.paymentSessions.values()).map((s) => ({ ...s })), rowCount: db.paymentSessions.size };
    }

    if (sql.includes('FROM wallet_ledger ORDER BY verified_at DESC')) {
      return { rows: Array.from(db.walletLedger.values()).map((l) => ({ ...l })), rowCount: db.walletLedger.size };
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

    if (sql.includes('order_batches')) {
      return { rows: [], rowCount: 0 };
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
              backingState.orderStatusHistory = txSnapshot.orderStatusHistory;
              backingState.supportTickets = txSnapshot.supportTickets;
              backingState.childPanels = txSnapshot.childPanels;
              backingState.serviceCatalog = txSnapshot.serviceCatalog;
              backingState.orderNotifications = txSnapshot.orderNotifications;
              backingState.contactInquiries = txSnapshot.contactInquiries;
              backingState.adminStaff = txSnapshot.adminStaff;
              backingState.adminActionOtps = txSnapshot.adminActionOtps;
              backingState.adminAuditLogs = txSnapshot.adminAuditLogs;
              backingState.manualAdjustments = txSnapshot.manualAdjustments;
              backingState.businessExpenses = txSnapshot.businessExpenses;
              backingState.nextOrderId = txSnapshot.nextOrderId;
              backingState.nextHistoryId = txSnapshot.nextHistoryId;
              backingState.nextTicketId = txSnapshot.nextTicketId;
              backingState.nextNotificationId = txSnapshot.nextNotificationId;
              backingState.nextInquiryId = txSnapshot.nextInquiryId;
              backingState.nextAuditId = txSnapshot.nextAuditId;
              backingState.nextExpenseId = txSnapshot.nextExpenseId;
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
  assert.match(sql, /CREATE TABLE IF NOT EXISTS order_status_history/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS manual_adjustments/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS business_expenses/);
  assert.match(sql, /balance_paise BIGINT/);
  assert.match(sql, /external_order_id TEXT UNIQUE/);
  assert.match(sql, /gateway_order_id TEXT NOT NULL UNIQUE/);
  assert.match(sql, /transaction_reference TEXT NOT NULL UNIQUE/);
  assert.match(sql, /trg_wallet_ledger_immutable/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON wallet_ledger/);
  assert.match(sql, /trg_manual_adjustments_immutable/);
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

test('NeonPaymentStore credits ₹5 base amount when payableAmountPaise was 502 and exposes unpaidQrSessions in admin overview', async () => {
  const { pool } = createMockPgPool();
  const store = new NeonPaymentStore(pool);

  await store.saveSession(
    makeSession({
      sessionId: 'QR5RSBASE01',
      uid: 'user_5rs',
      email: 'five@example.com',
      externalOrderId: 'FG_5RS_BASE',
      amountInr: 5,
      amountPaise: 500,
      payableAmountInr: 5.02,
      payableAmountPaise: 502,
      bonusRate: 0,
      bonusInr: 0,
      bonusPaise: 0,
      totalCreditInr: 5,
      totalCreditPaise: 500,
      status: 'pending',
    })
  );

  const beforeOverview = await store.getAdminOverviewStats();
  assert.equal(beforeOverview.unpaidQrSessions, 1);

  const unpaid = await store.listRecentUnpaidSessionsForUid('user_5rs', 5);
  assert.equal(unpaid.length, 1);
  assert.equal(unpaid[0]?.sessionId, 'QR5RSBASE01');

  const credit = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QR5RSBASE01',
    gatewayOrderId: 'FG_5RS_BASE',
    transactionReference: 'FG_ORD_FG_5RS_BASE',
    verifiedAmountPaise: 500,
    currency: 'INR',
    source: 'poll',
  });
  assert.equal(credit.outcome, 'credited');
  assert.equal(credit.balancePaise, 500);
  assert.equal(credit.ledgerEntry?.expectedAmountPaise, 500);
  assert.equal(credit.ledgerEntry?.verifiedAmountPaise, 500);

  const afterOverview = await store.getAdminOverviewStats();
  assert.equal(afterOverview.unpaidQrSessions, 0);
  assert.equal(afterOverview.totalDepositsInr, 5);
});

test('[MOCKED POOL] applyManualAdjustmentAtomic updates matching payment_sessions status to paid', async () => {
  const { pool, state } = createMockPgPool();
  const store = new NeonPaymentStore(pool);

  // Seed pending QR session
  await store.saveSession(
    makeSession({
      sessionId: 'QR_MANUAL_01',
      uid: 'user_manual_test',
      email: 'manual@example.com',
      mode: 'famgateway',
      externalOrderId: 'FG_MANUAL_01',
      amountInr: 100,
      amountPaise: 10000,
      payableAmountInr: 100,
      payableAmountPaise: 10000,
      bonusRate: 0,
      bonusInr: 0,
      bonusPaise: 0,
      totalCreditInr: 100,
      totalCreditPaise: 10000,
      status: 'pending',
    })
  );

  const beforeOverview = await store.getAdminOverviewStats();
  assert.equal(beforeOverview.unpaidQrSessions, 1);

  // Apply manual credit with sessionId
  const result = await store.applyManualAdjustmentAtomic({
    uid: 'user_manual_test',
    deltaPaise: 10000,
    reason: 'Manual reconciliation for QR_MANUAL_01 (manual@example.com)',
    actorEmail: 'admin@reseller.local',
    idempotencyKey: 'idemp_manual_credit_test_01',
    sessionId: 'QR_MANUAL_01',
  });

  assert.equal(result.ok, true);
  assert.equal(result.balancePaise, 10000);
  assert.ok(result.adjustment);

  // Verify that the session is now marked 'paid' with payment_ref set
  const sessionRow = state.paymentSessions.get('QR_MANUAL_01');
  assert.equal(sessionRow?.status, 'paid');
  assert.equal(sessionRow?.payment_ref, result.adjustment?.adjustmentId);
  assert.ok(sessionRow?.credited_at);

  const afterOverview = await store.getAdminOverviewStats();
  assert.equal(afterOverview.unpaidQrSessions, 0);
});

test('cancelPaymentSession marks pending QR session cancelled, excludes it from unpaid counts, and rejects paid sessions', async () => {
  const { pool, state } = createMockPgPool();
  const store = new NeonPaymentStore(pool);

  await store.saveSession(
    makeSession({
      sessionId: 'QR_CANCEL_01',
      uid: 'user_cancel_test',
      email: 'cancel@example.com',
      mode: 'famgateway',
      externalOrderId: 'FG_CANCEL_01',
      amountInr: 150,
      amountPaise: 15000,
      payableAmountInr: 150,
      payableAmountPaise: 15000,
      bonusRate: 0,
      bonusInr: 0,
      bonusPaise: 0,
      totalCreditInr: 150,
      totalCreditPaise: 15000,
      status: 'pending',
    })
  );

  await store.saveSession(
    makeSession({
      sessionId: 'QR_PAID_KEEP',
      uid: 'user_cancel_test',
      email: 'cancel@example.com',
      mode: 'famgateway',
      externalOrderId: 'FG_PAID_KEEP',
      amountInr: 200,
      amountPaise: 20000,
      payableAmountInr: 200,
      payableAmountPaise: 20000,
      bonusRate: 0,
      bonusInr: 0,
      bonusPaise: 0,
      totalCreditInr: 200,
      totalCreditPaise: 20000,
      status: 'paid',
    })
  );

  const beforeOverview = await store.getAdminOverviewStats();
  assert.equal(beforeOverview.unpaidQrSessions, 1);

  const cancelRes = await store.cancelPaymentSession({
    sessionId: 'QR_CANCEL_01',
    actorEmail: 'admin@reseller.local',
  });
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.status, 'cancelled');
  assert.equal(state.paymentSessions.get('QR_CANCEL_01')?.status, 'cancelled');

  // Idempotent on already cancelled session
  const repeatRes = await store.cancelPaymentSession({
    sessionId: 'QR_CANCEL_01',
    actorEmail: 'admin@reseller.local',
  });
  assert.equal(repeatRes.ok, true);
  assert.equal(repeatRes.status, 'cancelled');

  // Excluded from unpaid counts and recent unpaid sessions
  const afterOverview = await store.getAdminOverviewStats();
  assert.equal(afterOverview.unpaidQrSessions, 0);
  const recentUnpaid = await store.listRecentUnpaidSessionsForUid('user_cancel_test', 5);
  assert.equal(recentUnpaid.length, 0);

  // Rejects cancelling an already-paid session
  const paidRes = await store.cancelPaymentSession({
    sessionId: 'QR_PAID_KEEP',
    actorEmail: 'admin@reseller.local',
  });
  assert.equal(paidRes.ok, false);
  assert.equal(state.paymentSessions.get('QR_PAID_KEEP')?.status, 'paid');

  // Auto-credit rejects cancelled session
  const creditRes = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QR_CANCEL_01',
    gatewayOrderId: 'FG_CANCEL_01',
    transactionReference: 'UTR_SHOULD_NOT_CREDIT',
    verifiedAmountPaise: 15000,
    currency: 'INR',
    source: 'webhook',
  });
  assert.equal(creditRes.outcome, 'mismatch');
  assert.equal(creditRes.reason, 'session_cancelled');
});

test('NeonPaymentStore creates, authorizes, and closes customer support tickets', async () => {
  const { pool } = createMockPgPool();
  const store = new NeonPaymentStore(pool);

  const created = await store.createTicket('user_ticket_owner', {
    subject: 'Order speed question',
    category: 'Order Issue',
    message: 'Checking delivery cadence on my latest order.',
  });
  assert.equal(created.status, 'Open');

  const wrongUserClose = await store.closeTicket('user_other', created.id);
  assert.equal(wrongUserClose, null);

  const closed = await store.closeTicket('user_ticket_owner', created.id);
  assert.ok(closed);
  assert.equal(closed.status, 'Closed');
  assert.equal(closed.isLocked, true);

  // Customer reply on closed/locked ticket cannot reopen it
  const lockedReply = await store.replyTicket('user_ticket_owner', created.id, 'Please reopen');
  assert.equal(lockedReply, 'locked');

  const reclosed = await store.closeTicket('user_ticket_owner', created.id);
  assert.ok(reclosed);
  assert.equal(reclosed.status, 'Closed');

  // Customer sees closed ticket once before markClosedTicketsSeen + auto-delete
  const firstView = await store.listTickets('user_ticket_owner');
  assert.equal(firstView[0]?.status, 'Closed');
  await store.markClosedTicketsSeen('user_ticket_owner', [created.id]);

  // Next listTickets call auto-deletes from customer side
  const afterSeenView = await store.listTickets('user_ticket_owner');
  assert.equal(afterSeenView.some((t) => t.id === created.id), false);

  // Admin History still holds it and can permanently delete it
  const adminList = await store.listAllTicketsForAdmin(50);
  assert.equal(adminList.some((t) => t.id === created.id && t.status === 'Closed'), true);

  const deletedByAdmin = await store.adminDeleteTicket({
    ticketId: created.id,
    actorEmail: 'owner@pulsesmm.local',
  });
  assert.equal(deletedByAdmin, true);
  const adminAfterDelete = await store.listAllTicketsForAdmin(50);
  assert.equal(adminAfterDelete.some((t) => t.id === created.id), false);

  // Admin one-click close & lock
  const second = await store.createTicket('user_ticket_owner', {
    subject: 'Second ticket',
    category: 'Payment Issue',
    message: 'Checking UPI settlement',
  });
  const adminClosed = await store.adminCloseTicket({
    ticketId: second.id,
    actorEmail: 'owner@pulsesmm.local',
  });
  assert.ok(adminClosed);
  assert.equal(adminClosed.status, 'Closed');
  assert.equal(adminClosed.isLocked, true);
  assert.equal(
    await store.adminReplyTicket({
      ticketId: second.id,
      text: 'Late reply',
      status: 'Open',
      actorEmail: 'owner@pulsesmm.local',
    }),
    'locked'
  );
});

