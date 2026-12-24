-- =============================================================================
-- PulseSMM — Neon PostgreSQL Schema (Server-Authoritative Wallet & Payments)
-- =============================================================================
-- Run this SQL once in the Neon SQL Editor (https://console.neon.tech).
-- All INR amounts are stored as exact integer paise (BIGINT).
-- Never expose DATABASE_URL to frontend code or VITE_ variables.
-- Safe to re-run (uses IF NOT EXISTS / DROP TRIGGER IF EXISTS).
-- =============================================================================

CREATE TABLE IF NOT EXISTS wallet_accounts (
  uid TEXT PRIMARY KEY CHECK (char_length(uid) BETWEEN 1 AND 128),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  balance_paise BIGINT NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
