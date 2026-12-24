-- =============================================================================
-- PulseSMM — Neon PostgreSQL Schema (Server-Authoritative Wallet, Orders & Support)
-- =============================================================================
-- Run this SQL in the Neon SQL Editor (https://console.neon.tech).
-- All INR amounts are stored as exact integer paise (BIGINT).
-- Never expose DATABASE_URL to frontend code or VITE_ variables.
-- Safe to re-run (uses IF NOT EXISTS / ADD COLUMN IF NOT EXISTS).
-- =============================================================================

CREATE TABLE IF NOT EXISTS wallet_accounts (
  uid TEXT PRIMARY KEY CHECK (char_length(uid) BETWEEN 1 AND 128),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  balance_paise BIGINT NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  spent_paise BIGINT NOT NULL DEFAULT 0 CHECK (spent_paise >= 0),
  total_orders INTEGER NOT NULL DEFAULT 0 CHECK (total_orders >= 0),
  api_key_hash TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade existing installations safely
ALTER TABLE wallet_accounts
  ADD COLUMN IF NOT EXISTS spent_paise BIGINT NOT NULL DEFAULT 0 CHECK (spent_paise >= 0),
  ADD COLUMN IF NOT EXISTS total_orders INTEGER NOT NULL DEFAULT 0 CHECK (total_orders >= 0),
  ADD COLUMN IF NOT EXISTS api_key_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_accounts_api_key_hash
  ON wallet_accounts (api_key_hash)
  WHERE api_key_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_sessions (
  session_id TEXT PRIMARY KEY CHECK (char_length(session_id) BETWEEN 6 AND 64),
  uid TEXT NOT NULL CHECK (char_length(uid) BETWEEN 1 AND 128),
  email TEXT NOT NULL CHECK (char_length(email) BETWEEN 1 AND 254),
  mode TEXT NOT NULL CHECK (mode IN ('famgateway', 'direct_upi')),
  external_order_id TEXT UNIQUE,
  payable_amount_paise BIGINT NOT NULL CHECK (payable_amount_paise > 0),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  bonus_rate INTEGER NOT NULL DEFAULT 0 CHECK (bonus_rate >= 0 AND bonus_rate <= 100),
  bonus_paise BIGINT NOT NULL DEFAULT 0 CHECK (bonus_paise >= 0),
  total_credit_paise BIGINT NOT NULL CHECK (total_credit_paise = amount_paise + bonus_paise),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired')),
  payment_ref TEXT UNIQUE,
  credited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payment_sessions_uid_created_at
  ON payment_sessions (uid, created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  transaction_id TEXT PRIMARY KEY CHECK (char_length(transaction_id) BETWEEN 6 AND 64),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider = 'famgateway'),
  session_id TEXT NOT NULL UNIQUE REFERENCES payment_sessions(session_id) ON DELETE RESTRICT,
  gateway_order_id TEXT NOT NULL UNIQUE,
  transaction_reference TEXT NOT NULL UNIQUE,
  expected_amount_paise BIGINT NOT NULL CHECK (expected_amount_paise > 0),
  verified_amount_paise BIGINT NOT NULL CHECK (verified_amount_paise = expected_amount_paise),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  bonus_paise BIGINT NOT NULL DEFAULT 0 CHECK (bonus_paise >= 0),
  total_credit_paise BIGINT NOT NULL CHECK (total_credit_paise > 0),
  source TEXT NOT NULL CHECK (source IN ('webhook', 'poll')),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status = 'completed'),
  created_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_uid_verified_at
  ON wallet_ledger (uid, verified_at DESC);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key_hash TEXT PRIMARY KEY CHECK (char_length(key_hash) = 64),
  key_type TEXT NOT NULL CHECK (key_type IN ('gateway_order', 'transaction_ref')),
  session_id TEXT NOT NULL REFERENCES payment_sessions(session_id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_session_id
  ON idempotency_keys (session_id);

-- Enforce append-only immutability on wallet_ledger at the database level
CREATE OR REPLACE FUNCTION prevent_wallet_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'wallet_ledger is append-only and immutable (attempted %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_wallet_ledger_immutable ON wallet_ledger;
CREATE TRIGGER trg_wallet_ledger_immutable
  BEFORE UPDATE OR DELETE ON wallet_ledger
  FOR EACH ROW
  EXECUTE FUNCTION prevent_wallet_ledger_mutation();

-- =============================================================================
-- Append-only ledger for order debits, order refunds, and child panel debits
-- =============================================================================
CREATE TABLE IF NOT EXISTS wallet_transactions (
  tx_id TEXT PRIMARY KEY CHECK (char_length(tx_id) BETWEEN 6 AND 64),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('order_debit', 'order_refund', 'child_panel_debit')),
  delta_paise BIGINT NOT NULL,
  balance_after_paise BIGINT NOT NULL CHECK (balance_after_paise >= 0),
  reference_id TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_uid_created
  ON wallet_transactions (uid, created_at DESC);

DROP TRIGGER IF EXISTS trg_wallet_transactions_immutable ON wallet_transactions;
CREATE TRIGGER trg_wallet_transactions_immutable
  BEFORE UPDATE OR DELETE ON wallet_transactions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_wallet_ledger_mutation();

-- =============================================================================
-- Server-authoritative SMM Orders, Support Tickets & Child Panels
-- =============================================================================
CREATE SEQUENCE IF NOT EXISTS smm_orders_id_seq START WITH 100001;

CREATE TABLE IF NOT EXISTS smm_orders (
  order_id BIGINT PRIMARY KEY DEFAULT nextval('smm_orders_id_seq'),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  service_id INTEGER NOT NULL,
  service_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  target_link TEXT NOT NULL CHECK (char_length(target_link) BETWEEN 2 AND 512),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  charge_paise BIGINT NOT NULL CHECK (charge_paise > 0),
  start_count INTEGER NOT NULL DEFAULT 0,
  remains INTEGER NOT NULL CHECK (remains >= 0),
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'In Progress', 'Processing', 'Completed', 'Partial', 'Cancelled')),
  drip_runs INTEGER,
  drip_interval_minutes INTEGER,
  refill_requested BOOLEAN NOT NULL DEFAULT FALSE,
  refill_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  cancel_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_smm_orders_uid_created
  ON smm_orders (uid, order_id DESC);

CREATE SEQUENCE IF NOT EXISTS support_tickets_id_seq START WITH 1001;

CREATE TABLE IF NOT EXISTS support_tickets (
  ticket_id BIGINT PRIMARY KEY DEFAULT nextval('support_tickets_id_seq'),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  subject TEXT NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  category TEXT NOT NULL CHECK (category IN ('Order Issue', 'Refill Request', 'Payment / Deposit', 'API Support', 'Child Panel')),
  order_id TEXT,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Answered', 'Closed')),
  messages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_uid_updated
  ON support_tickets (uid, updated_at DESC);

CREATE TABLE IF NOT EXISTS child_panels (
  panel_id TEXT PRIMARY KEY CHECK (char_length(panel_id) BETWEEN 4 AND 64),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  domain TEXT NOT NULL UNIQUE CHECK (char_length(domain) BETWEEN 3 AND 253),
  currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD', 'EUR', 'PKR')),
  admin_username TEXT NOT NULL CHECK (char_length(admin_username) BETWEEN 3 AND 64),
  monthly_price_paise BIGINT NOT NULL CHECK (monthly_price_paise = 210000),
  status TEXT NOT NULL DEFAULT 'Deploying' CHECK (status IN ('Active', 'Deploying')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_child_panels_uid_created
  ON child_panels (uid, created_at DESC);
