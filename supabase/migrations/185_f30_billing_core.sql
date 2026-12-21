-- F30: plans, credits and billing (Razorpay). Core account, subscription,
-- order, payment, webhook and control tables. Service-role only: RLS is enabled
-- with no policies and anon/authenticated have no table or function access.
-- Idempotent DDL: safe to re-run.

CREATE TABLE IF NOT EXISTS public.billing_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SET NULL: deleting a user must keep working, and the account's payment history
  -- is kept for accounting. An ownerless unpaid account is re-homed by
  -- billing_account_for_brand (187).
  owner_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'trial'
    CHECK (status IN ('trial','active','past_due','halted','cancelled','comped','exempt')),
  billing_mode text CHECK (billing_mode IN ('subscription','invoice')),
  currency text CHECK (currency IN ('INR','USD')),
  billing_interval text CHECK (billing_interval IN ('month','year')),
  brands integer NOT NULL DEFAULT 1 CHECK (brands BETWEEN 1 AND 50),
  credits_per_month integer NOT NULL DEFAULT 0 CHECK (credits_per_month BETWEEN 0 AND 1000000),
  price_minor bigint CHECK (price_minor IS NULL OR price_minor >= 0),
  tax_minor bigint CHECK (tax_minor IS NULL OR tax_minor >= 0),
  current_period_start timestamptz,
  current_period_end timestamptz,
  next_grant_at timestamptz,
  pending_brands integer CHECK (pending_brands IS NULL OR pending_brands BETWEEN 1 AND 50),
  pending_credits integer CHECK (pending_credits IS NULL OR pending_credits BETWEEN 0 AND 1000000),
  pending_effective_at timestamptz,
  reauth_subscription_id text,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  trial_scan_used boolean NOT NULL DEFAULT false,
  billing_email text CHECK (billing_email IS NULL OR length(billing_email) <= 320),
  billing_name text CHECK (billing_name IS NULL OR length(billing_name) <= 200),
  billing_country text CHECK (billing_country IS NULL OR billing_country ~ '^[A-Z]{2}$'),
  gstin text CHECK (gstin IS NULL OR gstin ~ '^[0-9A-Z]{15}$'),
  comp_note text CHECK (comp_note IS NULL OR length(comp_note) <= 500),
  credits_low_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.billing_accounts ADD COLUMN IF NOT EXISTS trial_scan_used boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.billing_accounts.trial_scan_used IS
  'True once the account has claimed its one trial included scan; reset when the sweeper un-claims a failed trial scan.';
COMMENT ON COLUMN public.billing_accounts.next_grant_at IS
  'Next monthly plan-credit grant (annual invoice and comped accounts); NULL when grants happen on charge.';

CREATE TABLE IF NOT EXISTS public.billing_account_workspaces (
  brand_key text PRIMARY KEY REFERENCES public.customer_brands(brand_key) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  slot_state text NOT NULL DEFAULT 'active' CHECK (slot_state IN ('active','over_limit')),
  attached_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_account_workspaces_account_idx
  ON public.billing_account_workspaces (account_id, attached_at);

CREATE TABLE IF NOT EXISTS public.billing_provider_plans (
  plan_key text PRIMARY KEY,
  provider text NOT NULL DEFAULT 'razorpay' CHECK (provider = 'razorpay'),
  provider_plan_id text NOT NULL UNIQUE,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  period text NOT NULL CHECK (period IN ('monthly','yearly')),
  unit_amount_minor bigint NOT NULL CHECK (unit_amount_minor > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN public.billing_provider_plans.plan_key IS
  'period:currency:unit amount minor, e.g. monthly:INR:103840.';

CREATE TABLE IF NOT EXISTS public.billing_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  provider_subscription_id text NOT NULL UNIQUE,
  provider_plan_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  brands integer NOT NULL CHECK (brands BETWEEN 1 AND 50),
  credits integer NOT NULL CHECK (credits BETWEEN 0 AND 1000000),
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  status text NOT NULL CHECK (status IN ('created','authenticated','active','pending','halted','cancelled','completed','expired','paused')),
  payment_method text,
  short_url text,
  current_start timestamptz,
  current_end timestamptz,
  charge_at timestamptz,
  start_at timestamptz,
  replaces_id uuid REFERENCES public.billing_subscriptions(id) ON DELETE SET NULL,
  cancel_at_cycle_end boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_subscriptions_account_idx
  ON public.billing_subscriptions (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.billing_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('first_period','renewal','upgrade','topup')),
  provider_order_id text UNIQUE,
  provider_payment_link_id text UNIQUE,
  short_url text,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created','paid','failed','expired','cancelled')),
  apply jsonb NOT NULL CHECK (jsonb_typeof(apply) = 'object' AND pg_column_size(apply) < 4096),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  applied_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_orders_idem UNIQUE (account_id, idempotency_key)
);
COMMENT ON COLUMN public.billing_orders.apply IS
  'first_period/renewal: {brands, credits, interval, currency}; upgrade: {brands, credits, extraCredits}; topup: {credits}';

CREATE TABLE IF NOT EXISTS public.billing_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  provider_payment_id text NOT NULL UNIQUE,
  order_id uuid REFERENCES public.billing_orders(id) ON DELETE SET NULL,
  subscription_id uuid REFERENCES public.billing_subscriptions(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('subscription_charge','order')),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  status text NOT NULL CHECK (status IN ('captured','failed','refunded')),
  method text,
  period_start timestamptz,
  period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_payments_account_idx
  ON public.billing_payments (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.billing_webhook_events (
  event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 200),
  event text NOT NULL CHECK (length(event) <= 100),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  attempts integer NOT NULL DEFAULT 1,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 500),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX IF NOT EXISTS billing_webhook_events_payload_idx ON public.billing_webhook_events (payload_sha256);

CREATE TABLE IF NOT EXISTS public.billing_controls (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  purchases_paused boolean NOT NULL DEFAULT false,
  auto_paused boolean NOT NULL DEFAULT false,
  paused_reason text CHECK (paused_reason IS NULL OR length(paused_reason) <= 300),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
INSERT INTO public.billing_controls (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS billing_accounts_touch ON public.billing_accounts;
CREATE TRIGGER billing_accounts_touch BEFORE UPDATE ON public.billing_accounts
  FOR EACH ROW EXECUTE FUNCTION public.f01_touch_updated_at();
DROP TRIGGER IF EXISTS billing_subscriptions_touch ON public.billing_subscriptions;
CREATE TRIGGER billing_subscriptions_touch BEFORE UPDATE ON public.billing_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.f01_touch_updated_at();
DROP TRIGGER IF EXISTS billing_orders_touch ON public.billing_orders;
CREATE TRIGGER billing_orders_touch BEFORE UPDATE ON public.billing_orders
  FOR EACH ROW EXECUTE FUNCTION public.f01_touch_updated_at();

ALTER TABLE public.billing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_account_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_provider_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_controls ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.billing_accounts, public.billing_account_workspaces,
  public.billing_provider_plans, public.billing_subscriptions, public.billing_orders,
  public.billing_payments, public.billing_webhook_events, public.billing_controls
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.billing_accounts, public.billing_account_workspaces,
  public.billing_provider_plans, public.billing_subscriptions, public.billing_orders,
  public.billing_payments, public.billing_webhook_events, public.billing_controls
  TO service_role;
