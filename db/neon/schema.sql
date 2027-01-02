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
  ADD COLUMN IF NOT EXISTS api_key_hash TEXT,
  ADD COLUMN IF NOT EXISTS email TEXT;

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
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'cancelled')),
  payment_ref TEXT UNIQUE,
  credited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payment_sessions_status_check'
  ) THEN
    ALTER TABLE payment_sessions DROP CONSTRAINT payment_sessions_status_check;
  END IF;
  ALTER TABLE payment_sessions
    ADD CONSTRAINT payment_sessions_status_check
    CHECK (status IN ('pending', 'paid', 'expired', 'cancelled'));
END $$;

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
-- Append-only ledger for order debits, order refunds, admin adjustments & panels
-- =============================================================================
CREATE TABLE IF NOT EXISTS wallet_transactions (
  tx_id TEXT PRIMARY KEY CHECK (char_length(tx_id) BETWEEN 6 AND 64),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('order_debit', 'order_refund', 'child_panel_debit', 'admin_credit', 'admin_debit', 'provider_failure_refund')),
  delta_paise BIGINT NOT NULL,
  balance_after_paise BIGINT NOT NULL CHECK (balance_after_paise >= 0),
  reference_id TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade wallet_transactions check constraint & idempotency column safely on existing installations
ALTER TABLE wallet_transactions
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_transactions_idempotency_key
  ON wallet_transactions (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'wallet_transactions_tx_type_check'
  ) THEN
    ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_tx_type_check;
  END IF;
  ALTER TABLE wallet_transactions
    ADD CONSTRAINT wallet_transactions_tx_type_check
    CHECK (tx_type IN (
      'order_debit',
      'order_refund',
      'child_panel_debit',
      'admin_credit',
      'admin_debit',
      'provider_failure_refund',
      'manual_adjustment_credit',
      'manual_adjustment_debit'
    ));
END $$;

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_uid_created
  ON wallet_transactions (uid, created_at DESC);

DROP TRIGGER IF EXISTS trg_wallet_transactions_immutable ON wallet_transactions;
CREATE TRIGGER trg_wallet_transactions_immutable
  BEFORE UPDATE OR DELETE ON wallet_transactions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_wallet_ledger_mutation();

-- =============================================================================
-- Server-authoritative SMM Orders, Provider Tracking, Catalog, Tickets & Panels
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
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'In Progress', 'Processing', 'Completed', 'Partial', 'Cancelled', 'Failed')),
  drip_runs INTEGER,
  drip_interval_minutes INTEGER,
  refill_requested BOOLEAN NOT NULL DEFAULT FALSE,
  refill_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  cancel_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  provider_name TEXT NOT NULL DEFAULT 'manual',
  provider_service_id INTEGER,
  provider_order_id TEXT,
  provider_currency TEXT NOT NULL DEFAULT 'INR',
  exchange_rate_to_inr NUMERIC(12, 4) NOT NULL DEFAULT 1,
  provider_cost_raw NUMERIC(14, 6) NOT NULL DEFAULT 0,
  dispatch_status TEXT NOT NULL DEFAULT 'pending_dispatch' CHECK (dispatch_status IN ('pending_dispatch', 'dispatched', 'dispatch_failed', 'synced', 'manual')),
  provider_cost_paise BIGINT NOT NULL DEFAULT 0 CHECK (provider_cost_paise >= 0),
  profit_paise BIGINT NOT NULL DEFAULT 0,
  failure_reason TEXT,
  estimated_completion TEXT,
  completed_quantity INTEGER NOT NULL DEFAULT 0 CHECK (completed_quantity >= 0),
  provider_raw_status TEXT,
  last_sync_error TEXT,
  sync_attempts INTEGER NOT NULL DEFAULT 0 CHECK (sync_attempts >= 0),
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade existing smm_orders installations safely
ALTER TABLE smm_orders
  ADD COLUMN IF NOT EXISTS provider_name TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS provider_service_id INTEGER,
  ADD COLUMN IF NOT EXISTS provider_order_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS exchange_rate_to_inr NUMERIC(12, 4) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS provider_cost_raw NUMERIC(14, 6) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dispatch_status TEXT NOT NULL DEFAULT 'pending_dispatch',
  ADD COLUMN IF NOT EXISTS provider_cost_paise BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS profit_paise BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS estimated_completion TEXT,
  ADD COLUMN IF NOT EXISTS completed_quantity INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_raw_status TEXT,
  ADD COLUMN IF NOT EXISTS last_sync_error TEXT,
  ADD COLUMN IF NOT EXISTS sync_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'smm_orders_status_check'
  ) THEN
    ALTER TABLE smm_orders DROP CONSTRAINT smm_orders_status_check;
  END IF;
  ALTER TABLE smm_orders
    ADD CONSTRAINT smm_orders_status_check
    CHECK (status IN ('Pending', 'In Progress', 'Processing', 'Completed', 'Partial', 'Cancelled', 'Failed'));
END $$;

CREATE INDEX IF NOT EXISTS idx_smm_orders_uid_created
  ON smm_orders (uid, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_smm_orders_dispatch_status
  ON smm_orders (dispatch_status, status);

CREATE INDEX IF NOT EXISTS idx_smm_orders_pending_sync
  ON smm_orders (last_synced_at ASC NULLS FIRST, order_id ASC)
  WHERE provider_order_id IS NOT NULL AND status NOT IN ('Completed', 'Cancelled', 'Failed');

CREATE SEQUENCE IF NOT EXISTS order_status_history_id_seq START WITH 1;

CREATE TABLE IF NOT EXISTS order_status_history (
  history_id BIGINT PRIMARY KEY DEFAULT nextval('order_status_history_id_seq'),
  order_id BIGINT NOT NULL REFERENCES smm_orders(order_id) ON DELETE CASCADE,
  previous_status TEXT,
  next_status TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('customer_order', 'provider_dispatch', 'provider_sync', 'cron_sync', 'admin', 'admin_update')),
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'order_status_history_source_check'
  ) THEN
    ALTER TABLE order_status_history DROP CONSTRAINT order_status_history_source_check;
  END IF;
  ALTER TABLE order_status_history
    ADD CONSTRAINT order_status_history_source_check
    CHECK (source IN ('customer_order', 'provider_dispatch', 'provider_sync', 'cron_sync', 'admin', 'admin_update'));
END $$;

CREATE INDEX IF NOT EXISTS idx_order_status_history_order_created
  ON order_status_history (order_id, created_at ASC);

CREATE TABLE IF NOT EXISTS service_catalog (
  service_id INTEGER PRIMARY KEY CHECK (service_id > 0),
  provider_service_id INTEGER,
  provider_name TEXT NOT NULL DEFAULT 'manual',
  provider_currency TEXT NOT NULL DEFAULT 'USD',
  platform TEXT NOT NULL,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  service_type TEXT NOT NULL DEFAULT 'Default',
  service_kind TEXT NOT NULL CHECK (service_kind IN ('ad_campaign', 'traffic', 'legacy_restricted')),
  provider_rate_per_1k_paise BIGINT NOT NULL DEFAULT 0 CHECK (provider_rate_per_1k_paise >= 0),
  customer_rate_per_1k_paise BIGINT NOT NULL CHECK (customer_rate_per_1k_paise >= 0),
  markup_percent INTEGER NOT NULL DEFAULT 25 CHECK (markup_percent >= 0 AND markup_percent <= 10000),
  min_qty INTEGER NOT NULL CHECK (min_qty > 0),
  max_qty INTEGER NOT NULL CHECK (max_qty >= min_qty),
  avg_time TEXT NOT NULL DEFAULT '0 - 1 hour',
  start_time TEXT NOT NULL DEFAULT '0 - 1 hour',
  speed TEXT NOT NULL DEFAULT 'Automated',
  refill_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  refill_label TEXT NOT NULL DEFAULT 'Guaranteed Delivery',
  cancel_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  drop_rate TEXT NOT NULL DEFAULT '0%',
  description TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade existing service_catalog installations safely
ALTER TABLE service_catalog
  ADD COLUMN IF NOT EXISTS provider_name TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS provider_currency TEXT NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS auto_batch_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS batch_size INTEGER,
  ADD COLUMN IF NOT EXISTS batch_interval_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS batch_jitter_percent INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS batch_min_quantity INTEGER;

ALTER TABLE smm_orders
  ADD COLUMN IF NOT EXISTS delivery_curve TEXT;

CREATE SEQUENCE IF NOT EXISTS order_batches_id_seq START WITH 1;

CREATE TABLE IF NOT EXISTS order_batches (
  batch_id BIGINT PRIMARY KEY DEFAULT nextval('order_batches_id_seq'),
  order_id BIGINT NOT NULL REFERENCES smm_orders(order_id) ON DELETE CASCADE,
  batch_index INTEGER NOT NULL CHECK (batch_index > 0),
  total_batches INTEGER NOT NULL CHECK (total_batches > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  scheduled_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'dispatching', 'dispatched', 'completed', 'partial', 'failed', 'cancelled')),
  provider_order_id TEXT,
  provider_raw_status TEXT,
  remains INTEGER NOT NULL CHECK (remains >= 0),
  completed_quantity INTEGER NOT NULL DEFAULT 0 CHECK (completed_quantity >= 0),
  provider_cost_paise BIGINT NOT NULL DEFAULT 0 CHECK (provider_cost_paise >= 0),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  dispatched_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_id, batch_index)
);

CREATE INDEX IF NOT EXISTS idx_order_batches_due
  ON order_batches (status, scheduled_at ASC);

CREATE INDEX IF NOT EXISTS idx_order_batches_order_id
  ON order_batches (order_id, batch_index ASC);

CREATE INDEX IF NOT EXISTS idx_order_batches_active_sync
  ON order_batches (synced_at ASC NULLS FIRST, batch_id ASC)
  WHERE status IN ('dispatched', 'partial') AND provider_order_id IS NOT NULL;

-- Hashed, single-use confirmation OTPs for sensitive admin/owner actions
CREATE TABLE IF NOT EXISTS admin_action_otps (
  challenge_id TEXT PRIMARY KEY,
  actor_email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('add_funds', 'refund_order', 'verify_payment', 'verify_all_payments')),
  action_hash TEXT NOT NULL,
  action_summary TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_action_otps_actor_action
  ON admin_action_otps (actor_email, purpose, action_hash, created_at DESC);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'service_catalog_markup_percent_check'
  ) THEN
    ALTER TABLE service_catalog DROP CONSTRAINT service_catalog_markup_percent_check;
  END IF;
  ALTER TABLE service_catalog
    ADD CONSTRAINT service_catalog_markup_percent_check
    CHECK (markup_percent >= 0 AND markup_percent <= 10000);
END $$;

CREATE INDEX IF NOT EXISTS idx_service_catalog_active
  ON service_catalog (is_active, platform, service_id);

CREATE SEQUENCE IF NOT EXISTS order_notifications_id_seq START WITH 1;

CREATE TABLE IF NOT EXISTS order_notifications (
  notification_id BIGINT PRIMARY KEY DEFAULT nextval('order_notifications_id_seq'),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  order_id BIGINT,
  kind TEXT NOT NULL CHECK (kind IN (
    'dispatch_failed_refunded',
    'partial_refunded',
    'order_completed',
    'ticket_replied',
    'order_failed',
    'order_partial',
    'order_cancelled',
    'manual_adjustment'
  )),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 500),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'order_notifications_kind_check'
  ) THEN
    ALTER TABLE order_notifications DROP CONSTRAINT order_notifications_kind_check;
  END IF;
  ALTER TABLE order_notifications
    ADD CONSTRAINT order_notifications_kind_check
    CHECK (kind IN (
      'dispatch_failed_refunded',
      'partial_refunded',
      'order_completed',
      'ticket_replied',
      'order_failed',
      'order_partial',
      'order_cancelled',
      'manual_adjustment'
    ));
END $$;

CREATE INDEX IF NOT EXISTS idx_order_notifications_uid_created
  ON order_notifications (uid, is_read, created_at DESC);

CREATE SEQUENCE IF NOT EXISTS support_tickets_id_seq START WITH 1001;

CREATE TABLE IF NOT EXISTS support_tickets (
  ticket_id BIGINT PRIMARY KEY DEFAULT nextval('support_tickets_id_seq'),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  subject TEXT NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  category TEXT NOT NULL CHECK (category IN (
    'Order not starting',
    'Order delayed',
    'Order partially completed',
    'Order marked completed but issue remains',
    'Incorrect order information',
    'Payment or wallet issue',
    'Order Delay',
    'Incorrect Status',
    'Partial Delivery',
    'Payment Issue',
    'Cancellation Request',
    'Refund Review',
    'Other',
    'Order Issue',
    'Refill Request',
    'Payment / Deposit',
    'API Support',
    'Child Panel'
  )),
  order_id TEXT,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Under Review', 'Awaiting Customer', 'Answered', 'Resolved', 'Closed')),
  messages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  internal_notes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  locked_at TIMESTAMPTZ,
  closed_by TEXT CHECK (closed_by IN ('customer', 'admin')),
  customer_seen_closed_at TIMESTAMPTZ,
  customer_deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade existing support_tickets installations safely
ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS internal_notes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closed_by TEXT,
  ADD COLUMN IF NOT EXISTS customer_seen_closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS customer_deleted_at TIMESTAMPTZ;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'support_tickets_category_check'
  ) THEN
    ALTER TABLE support_tickets DROP CONSTRAINT support_tickets_category_check;
  END IF;
  ALTER TABLE support_tickets
    ADD CONSTRAINT support_tickets_category_check
    CHECK (category IN (
      'Order not starting',
      'Order delayed',
      'Order partially completed',
      'Order marked completed but issue remains',
      'Incorrect order information',
      'Payment or wallet issue',
      'Order Delay',
      'Incorrect Status',
      'Partial Delivery',
      'Payment Issue',
      'Cancellation Request',
      'Refund Review',
      'Other',
      'Order Issue',
      'Refill Request',
      'Payment / Deposit',
      'API Support',
      'Child Panel'
    ));

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'support_tickets_status_check'
  ) THEN
    ALTER TABLE support_tickets DROP CONSTRAINT support_tickets_status_check;
  END IF;
  ALTER TABLE support_tickets
    ADD CONSTRAINT support_tickets_status_check
    CHECK (status IN ('Open', 'Under Review', 'Awaiting Customer', 'Answered', 'Resolved', 'Closed'));
END $$;

CREATE INDEX IF NOT EXISTS idx_support_tickets_uid_updated
  ON support_tickets (uid, updated_at DESC);

CREATE SEQUENCE IF NOT EXISTS contact_inquiries_id_seq START WITH 1;

CREATE TABLE IF NOT EXISTS contact_inquiries (
  inquiry_id BIGINT PRIMARY KEY DEFAULT nextval('contact_inquiries_id_seq'),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  email TEXT NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 4000),
  uid TEXT,
  status TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Reviewed', 'Replied', 'Closed')),
  admin_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contact_inquiries_created
  ON contact_inquiries (status, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_staff (
  email TEXT PRIMARY KEY CHECK (char_length(email) BETWEEN 3 AND 254),
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner', 'staff')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  otp_email TEXT,
  permissions_json JSONB,
  added_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE admin_staff ADD COLUMN IF NOT EXISTS otp_email TEXT;
ALTER TABLE admin_staff ADD COLUMN IF NOT EXISTS permissions_json JSONB;

INSERT INTO admin_staff (email, role, active, permissions_json, added_by, created_at)
VALUES (
  'manish.help.offcial@gmail.com',
  'staff',
  TRUE,
  '["view_orders","manage_orders","view_customers","tickets","catalog","view_staff"]'::jsonb,
  'yuvrajfack@gmail.com',
  NOW()
)
ON CONFLICT (email) DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS admin_audit_logs_id_seq START WITH 1;

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  audit_id BIGINT PRIMARY KEY DEFAULT nextval('admin_audit_logs_id_seq'),
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
  ON admin_audit_logs (created_at DESC);

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON admin_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_wallet_ledger_mutation();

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

-- Append-only manual wallet adjustments (strictly admin-authorized, idempotent)
CREATE TABLE IF NOT EXISTS manual_adjustments (
  adjustment_id TEXT PRIMARY KEY CHECK (char_length(adjustment_id) BETWEEN 6 AND 64),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  uid TEXT NOT NULL REFERENCES wallet_accounts(uid) ON DELETE RESTRICT,
  order_id BIGINT,
  ticket_id BIGINT,
  delta_paise BIGINT NOT NULL CHECK (delta_paise <> 0),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 240),
  actor_email TEXT NOT NULL,
  tx_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_manual_adjustments_uid_created
  ON manual_adjustments (uid, created_at DESC);

DROP TRIGGER IF EXISTS trg_manual_adjustments_immutable ON manual_adjustments;
CREATE TRIGGER trg_manual_adjustments_immutable
  BEFORE UPDATE OR DELETE ON manual_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION prevent_wallet_ledger_mutation();

-- Business expenses & gateway fee tracking for accurate Net Profit reporting
CREATE SEQUENCE IF NOT EXISTS business_expenses_id_seq START WITH 1;

CREATE TABLE IF NOT EXISTS business_expenses (
  expense_id BIGINT PRIMARY KEY DEFAULT nextval('business_expenses_id_seq'),
  category TEXT NOT NULL CHECK (category IN ('gateway_fee', 'provider_topup', 'operating_expense', 'other')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise >= 0),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 3 AND 240),
  reference_id TEXT,
  recorded_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_business_expenses_created
  ON business_expenses (created_at DESC);

-- Ensure legacy YouTube and Website Traffic services are removed from catalog
DELETE FROM service_catalog WHERE platform IN ('YouTube', 'Website Traffic') OR service_id IN (1526, 2071, 9001, 1137);
