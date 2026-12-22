# F30 — Plans, credits and billing (Razorpay)

> <!-- doc-status -->
> **Status: LIVE.** Implementation spec. In progress.

| Field | Value |
|---|---|
| ID | F30 |
| Wave | 6 |
| Comparison rows covered | Billing (previously excluded; owner decision 21 December 2026) |
| Depends on | F01, F03, F09, F10, F11, F15, F16, F18, F25 (all merged) |
| Blocks | — |
| Reserved migrations | 185–189 |
| Feature flag | `FEATURE_BILLING` (`off` / `on` / `allowlist` + `FEATURE_BILLING_BRANDS`) |
| Spend features | none (credits sit above F01 spend holds; they are not a spend feature) |
| OpenSEO reference | none (OpenSEO sells dollar usage credits; Perceev sells scope + fixed-price credits) |

Source of truth for prices and margins: the owner's pricing brief `perceev-seo-api-credits.html`, revision 7 (21 December 2026). Every number below comes from it.

## 1. Summary

Customers pick two sliders — **brands** and **credits a month** — from a $50 minimum ($50 = 1 brand + 1,000 credits; +$30 per extra brand; +$10 per extra 1,000 credits), pay through Razorpay, and get every engine on a weekly scan of 30 questions per brand plus a credit wallet for everything else. Credits are a retail unit (1 credit = $0.01) with a fixed price per action; customers never see vendor dollars. Behind the wallet, every account has a **provider budget** — the worst-case DataForSEO/OpenRouter dollars its plan can consume — which Perceev enforces through the existing F01 spend caps and checks against the live provider balances (the "float") on an operator page. The owner connects Razorpay with three secrets and a webhook URL; plans, subscriptions, renewals, upgrades, downgrades, top-ups, RBI-limit handling and alerts are automatic.

## 2. What OpenSEO does (observed)

Not applicable. OpenSEO's hosted billing (Autumn/Stripe dollar credits) was excluded by decision (`features/README.md`, "Excluded by decision"). F30 follows the Perceev pricing brief instead.

## 3. What Perceev has today

- F01 spend guard: `reserve_spend`/`settle_spend`/`release_spend` (`041_f01_spend.sql`), per-workspace `workspace_spend_limits` (daily/monthly USD caps, enforced at reservation), `paid_feature_controls`.
- F03 cost ledger: every provider cost lands in `spend_ledger` (scans through `sync_probe_attempt_costs`/`settle_scan_hold`, `050_f03_cost_ledger.sql`).
- F09 price before running: `quote()` / `requireApprovedPrice()` / `recordApproval()` in `src/shared/pricing/pricedActions.ts`; 29 priced actions registered from `src/shared/pricing/actions/index.ts`; UI `CostReviewDialog`, `PricedActionButton`, `usePriceQuote`, `MonthlyProjection` show **USD**.
- Workspaces: `customer_brands` + `customer_brand_memberships(role owner|member)`; created by RPC `create_customer_workspace` (onboarding, `/api/customer/onboard`), operator `POST /api/customers/invite` (direct inserts), QA qualification. No account/billing concept exists.
- F25 email outbox (`enqueueEmail`, `email_outbox.template` CHECK list), no operator-recipient email.
- DataForSEO `fetchUserData()` (`src/shared/providers/dataforseo/appendix.ts`) exists but is unused by the app; no OpenRouter balance call; no low-balance alert.
- **Must not break:** P0 dispatch controls (`claim_probe_dispatch`), existing USD caps for pilot workspaces, every existing priced-action test, F10 skip reasons, the operator perimeter. With `FEATURE_BILLING` off, behaviour is byte-for-byte today's.

## 4. Target behaviour and acceptance criteria

### 4.1 Pricing maths (pure, `src/shared/billing/`)
- **F30-AC-01** `monthlyPriceUsd({brands, credits}) = 50 + 30·(brands−1) + 10·(credits−1000)/1000`; brands 1–10, credits 1,000–20,000 in steps of 1,000; anything else → `AppError 400 invalid_plan`. Units = price ÷ 10. *Unit.*
- **F30-AC-02** USD: per period `units × 1000` cents a month, `units × 10000` a year (annual = 10 months, "2 months free"); no tax. INR: per unit `BILLING_INR_UNIT_PAISE` (default 88000) excl. GST; unit total `round(unitPaise × 1.18)`; period total `units × unitTotal` (×10 for a year); tax = total − units × unitPaise × (1 or 10). *Unit.*
- **F30-AC-03** Billing mode: `subscription` (Razorpay auto-debit) for monthly plans unless INR monthly total > ₹15,000 (1,500,000 paise, RBI e-mandate limit); annual plans and over-limit INR monthly plans use `invoice` mode (one-time order now, payment link for each renewal). *Unit.*
- **F30-AC-04** Proration of an upgrade: `ceil((newTotalMinor − oldTotalMinor) × remainingSeconds / periodSeconds)`, never negative; prorated extra credits `ceil((newCredits − oldCredits) × remaining / period)`. *Unit.*
- **F30-AC-05** Provider budget per brand per month = `30 × 4.33 × (4 × 0.0012 + P) × 1.25` with `P = BILLING_PERPLEXITY_ANSWER_USD` (default 0.0055) → $1.67; credit budget = credits × $0.0025. Solo budget = $4.17. *Unit.*

### 4.2 Credits
- **F30-AC-06** Every registered priced action has exactly one rate-card entry (guard test compares the registry with `RATE_CARD`). Charge modes: `sync` (charged inside the request), `job` (charged, settled when the job ends), `custom` (the action's own service charges), `none` (approves future spend; no charge). *Unit.*
- **F30-AC-07** Credit price = the entry's own function; default `max(base, ceil(400 × quote.totalUsd))` so provider cost ≤ 25% of retail at the quote's cap; a $0 quote (everything cached or reused) costs 0 credits. Scans: per answer AI Overview / AI Mode / ChatGPT / Gemini 1, Perplexity 10. Explorer: per model answer ChatGPT 40, Gemini 50, Perplexity 20. *Unit.*
- **F30-AC-08** Wallet buckets: `plan` (monthly grant, expires at period end), `upgrade` (prorated, expires at period end), `topup` (expires +12 months), `trial`, `adjustment`. Holds draw plan/upgrade/trial/adjustment first (earliest expiry first), top-ups last. *DB.*
- **F30-AC-09** `billing_hold_credits` is atomic (account row lock), idempotent on `(account, idempotency_key)`, refuses with `insufficient_credits` when available < requested, and writes a ledger row. Settle debits `min(used, held)` and returns the rest to the same buckets (returned credits in an expired bucket expire). *DB.*
- **F30-AC-10** A credit hold attached to a subject settles from the subject's terminal state: F01 job `completed`/`partial` → debit; `failed`/`cancelled` → release. Scan: `complete` → debit; `failed`/`cancelled` → debit in proportion to delivered answers. Explore run / site audit / rank check run / content job: success-like → debit, failure → release. Unattached holds past their deadline (30 min) → released with reason `orphaned`. *DB.*
- **F30-AC-11** The first scan of each brand per ISO week (Monday 00:00 UTC) is **included** for up to 30 questions on every engine; extra questions and every further scan cost credits. A trial account gets one included scan (whole panel). An included scan that fails with nothing delivered gives its allowance back. *DB + unit.*
- **F30-AC-12** `quote()` adds `credits` to the quote for billing-managed workspaces: `{required, included, includedReason, available, sufficient, status, blocked}`; unmanaged workspaces get no `credits` field (quote JSON unchanged). *Unit.*
- **F30-AC-13** `requireApprovedPrice()` refuses billing-managed runs with **402**: `subscription_required` (status trial/halted/cancelled and nothing included), `brand_slot_required` (workspace over the plan's brand count), `insufficient_credits` (details `{required, available}`), each with a `recovery`. Actions that owe 0 credits are never refused for the plan's status (free baseline audit, first question setup, approve-recurring saves); the included weekly scan still needs an active plan. For `sync`/`job` entries it returns a `charge` (hold) the caller must `complete()`/`refund()` or `attach()`. *Unit + route.*
- **F30-AC-14** Every caller of `requireApprovedPrice` handles the charge (guard test: each non-test caller file either uses `.charge` or passes `{ charge: false }`). *Unit (guard).*

### 4.3 Accounts, subscriptions, payments
- **F30-AC-15** Each workspace belongs to exactly one billing account (the account of its first owner). An owner membership insert attaches the workspace automatically (trigger); existing workspaces attach lazily (`billing_account_for_brand`). Slots: the first `brands` attached workspaces are `active`, others `over_limit`; the account owner may choose which are active. *DB.*
- **F30-AC-16** Checkout (account owner only): subscription mode creates a Razorpay subscription (quantity = units, monthly plan auto-provisioned per currency and unit price) and returns Checkout options; invoice mode creates a Razorpay order. Purchases are refused with 503 `purchases_paused` when the operator (or the float monitor) paused them, and 503 `billing_not_configured` without Razorpay secrets. *Route.*
- **F30-AC-17** Confirm verifies the Checkout signature (`HMAC_SHA256(payment_id|subscription_id)` or `(order_id|payment_id)` with the key secret) → 400 `invalid_signature` on mismatch; on success it fetches the payment and applies it idempotently (the same work the webhook does). *Route.*
- **F30-AC-18** Webhook `POST /api/billing/razorpay/webhook`: raw-body HMAC with `RAZORPAY_WEBHOOK_SECRET` (401 on mismatch), dedupe on `x-razorpay-event-id`, handles `subscription.authenticated|activated|charged|pending|halted|cancelled|completed|expired|paused|resumed|updated`, `order.paid`, `payment.captured`, `payment.failed`, `payment_link.paid`, `refund.processed`; unknown events → 200 ignored; processing errors → 500 so Razorpay retries. *Route.*
- **F30-AC-19** `subscription.charged` (and paid orders) atomically: record the payment once, set the period, apply a due pending change, expire the previous plan bucket, grant the period's plan credits, recompute slots, sync spend caps. Annual accounts get a fresh 1-month plan grant each month. *DB.*
- **F30-AC-20** Upgrade mid-period = one-time prorated order; on payment brands and prorated credits apply at once, and the renewal amount moves to the new quantity (card subscription: PATCH `schedule_change_at=cycle_end`; UPI/e-mandate: a replacement subscription starting at period end that the customer authorises, then the old one is cancelled at cycle end). Downgrades and credit decreases apply at renewal. Cancel = at period end. *Route + unit.*
- **F30-AC-21** Payment trouble: `subscription.pending` → `past_due` (service continues, email); `subscription.halted` → `halted` (paid actions and included scans refused, spend caps 0, email with re-authorise link). Invoice-mode renewal unpaid 3 days after period end → `halted`. *Unit + DB.*
- **F30-AC-22** Top-up: $10 (or INR equivalent incl. GST) per 1,000 credits, 1–20 blocks, one-time order, credits last 12 months. *Route.*

### 4.4 Enforcement through spend caps (provider budget per tenant)
- **F30-AC-23** For a billing-managed account, `workspace_spend_limits.monthly_cap_usd` of each workspace = `2 × brandScanBudget + (creditsPerMonth + topupRemaining) × 0.0025` when the account may spend and the slot is active; `BILLING_TRIAL_CAP_USD` (default 2) for trial; `0` when halted/cancelled/over-limit. `daily_cap_usd` null. Rows written with `updated_by = 'billing'`, and only for workspaces where `FEATURE_BILLING` is on; accounts with status `exempt` and workspaces outside the flag are never touched. *Unit + DB.*

### 4.5 Provider float (operator)
- **F30-AC-24** `/ops/billing` shows: Razorpay connection (configured, test/live, webhook secret set, last webhook time, provisioned plans); purchases paused toggle; provider balances (DataForSEO `user_data.money.balance`, OpenRouter `total_credits − total_usage`) with fetch time; committed provider liability per pool (Σ over paying accounts of `max(0, budget − spent this period)`), headroom, and "fits N more Solo plans"; per-account allocation table (owner, status, plan, price, period end, credits available, budget, spent, remaining). *Route + browser.*
- **F30-AC-25** Periodic `billing.balances` (every 10 min) snapshots balances; if a pool's headroom < 0 and `BILLING_PAUSE_ON_SHORTFALL` ≠ `off`, purchases are auto-paused (and auto-unpaused when headroom recovers, only if the pause was automatic); when headroom < `BILLING_FLOAT_MIN_HEADROOM_USD` (default 25) an operator email goes to `BILLING_ALERT_USER_ID` at most every 6 hours. *Unit.*
- **F30-AC-26** Operator actions: grant/adjust credits with a note, set an account `comped` (entitlements without payment, monthly grants) or `exempt` (not billing-managed — pilots), resync a subscription from Razorpay, pause/unpause purchases. *Route.*

### 4.6 Customer UI
- **F30-AC-27** `/portal/settings/billing` (Settings → Billing, flag `billing`): plan summary, credits (available, plan vs top-up, next expiry, usage by group this period), two sliders + presets + currency + monthly/annual with live price and RBI notice, subscribe/upgrade/schedule-downgrade, top-up, brand slots, billing history, cancel; members see read-only summary and the owner's masked email. Razorpay Checkout opens in-page. *Browser.*
- **F30-AC-28** Price dialogs show credits for billing-managed workspaces: every price names its credit count, including 0: an action that owes nothing reads "{Subject} uses 0 credits. {reason}" (Subject: "This scan" for a scan, otherwise "This"; reason: the weekly allowance sentence / "Your trial includes this scan." / "Your first question setup is included in your plan." / "It's included in your plan."), owner decision 2026-12-21; the weekly allowance sentence, also shown for a weekly or monthly schedule, is "Included in your plan: one scan a week, up to 30 questions (worth {n} credits). Extra scans that week use credits." where {n} is `quote.credits.weeklyAllowance.credits`, 30 questions on the workspace's engines at the rate card (owner decision 2026-12-22); a schedule of more than 30 questions adds "The {x} extra questions use {m} credits each scan." before the last sentence; a tracker that is free to save but charges each scheduled run (`backlinks.snapshots.track`, `rank_tracking.config.save`; `quote.credits.scheduledRun`) reads "Starting tracking uses 0 credits. Each {interval} snapshot uses {n} credits (about {m} credits a month)." / "Saving tracking uses 0 credits. Each {interval} check of these keywords uses {n} credits (about {m} credits a month)."; weekly scan with more than 30 questions "Your weekly scan covers 30 questions. The {x} extra questions use {n} credits."; extra scan "This extra scan of {q} questions on {e} engines uses {n} credits."; other actions "This uses {n} credits."; short balance → blocked with "Buy credits" link; `PricedActionButton` label "· {n} credits" (including "· 0 credits"; "1 credit" is singular), where {n} includes every priced request the same click starts and charges separately (`quote.followUpCharges` → `quote.credits.alsoCharged`, e.g. a backlink or domain lookup's first rows page; the dialog reads "This uses {total} credits ({n} credits, plus {m} credits to load {what})." and the insufficient-credits check uses the total) and the price shows only once it prices the current input; quote notes about a provider dollar amount (`cost_note`, `schedule_note`, `typical_cost`, `cap_note`, "this amount") are hidden in credits mode. USD remains for unmanaged workspaces. *Browser.*
- **F30-AC-29** `/portal/usage` shows credits usage (by group, recent debits) instead of USD for billing-managed workspaces. *Browser.*

## 5. Scope

**In scope:** everything in §4; migrations 185–188 (189 reserved); emails `billing_payment_failed`, `billing_credits_low`, `billing_renewal_due`, `billing_float_low`; DB harness, browser harness, docs and paperwork.

**Out of scope:** GST invoice PDF generation (Razorpay issues invoices; owner configures GST in the Razorpay dashboard); Google AI Mode engine (shown "coming soon"; its cost is already in the budget); daily-scan add-on; coupons/offers; refunds initiated from Perceev (operator uses the Razorpay dashboard; `refund.processed` is recorded, credits are not clawed back); F28 operator plans (F28 is a spec; when built it must treat F30 accounts as the paid plan source — see §11); infrastructure cost measurement.

## 6. Design

### 6.1 Data model

All F30 tables: RLS enabled, **no policies** (service-role only); customers read through routes. *Deviation from conventions §6.8:* account-scoped tables have no `brand_key`; tenant isolation is enforced in the routes (account owner / member checks) and asserted in `tests/customer-uat.sql`.

#### `185_f30_billing_core.sql`

```sql
CREATE TABLE IF NOT EXISTS public.billing_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,   -- keeps payment history; an ownerless unpaid account is re-homed by billing_account_for_brand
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
  next_grant_at timestamptz,                       -- annual/comped: next monthly plan grant
  pending_brands integer CHECK (pending_brands IS NULL OR pending_brands BETWEEN 1 AND 50),
  pending_credits integer CHECK (pending_credits IS NULL OR pending_credits BETWEEN 0 AND 1000000),
  pending_effective_at timestamptz,
  reauth_subscription_id text,                     -- replacement Razorpay subscription awaiting customer authorisation
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  billing_email text CHECK (billing_email IS NULL OR length(billing_email) <= 320),
  billing_name text CHECK (billing_name IS NULL OR length(billing_name) <= 200),
  billing_country text CHECK (billing_country IS NULL OR billing_country ~ '^[A-Z]{2}$'),
  gstin text CHECK (gstin IS NULL OR gstin ~ '^[0-9A-Z]{15}$'),
  comp_note text CHECK (comp_note IS NULL OR length(comp_note) <= 500),
  credits_low_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.billing_account_workspaces (
  brand_key text PRIMARY KEY REFERENCES public.customer_brands(brand_key) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  slot_state text NOT NULL DEFAULT 'active' CHECK (slot_state IN ('active','over_limit')),
  attached_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_account_workspaces_account_idx ON public.billing_account_workspaces (account_id, attached_at);

CREATE TABLE IF NOT EXISTS public.billing_provider_plans (
  plan_key text PRIMARY KEY,                       -- 'monthly:INR:103840' = period:currency:unit amount minor
  provider text NOT NULL DEFAULT 'razorpay' CHECK (provider = 'razorpay'),
  provider_plan_id text NOT NULL UNIQUE,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  period text NOT NULL CHECK (period IN ('monthly','yearly')),
  unit_amount_minor bigint NOT NULL CHECK (unit_amount_minor > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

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
CREATE INDEX IF NOT EXISTS billing_subscriptions_account_idx ON public.billing_subscriptions (account_id, created_at DESC);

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
CREATE INDEX IF NOT EXISTS billing_payments_account_idx ON public.billing_payments (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.billing_webhook_events (
  event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 200),
  event text NOT NULL CHECK (length(event) <= 100),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  attempts integer NOT NULL DEFAULT 1,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 500),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.billing_controls (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  purchases_paused boolean NOT NULL DEFAULT false,
  auto_paused boolean NOT NULL DEFAULT false,
  paused_reason text CHECK (paused_reason IS NULL OR length(paused_reason) <= 300),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
INSERT INTO public.billing_controls (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
```
Plus `updated_at` triggers on `billing_accounts`, `billing_subscriptions`, `billing_orders` (reuse the repo's existing `set_updated_at`-style trigger function if one exists, else define `billing_touch_updated_at()`), `ALTER TABLE … ENABLE ROW LEVEL SECURITY` on every table, `REVOKE ALL … FROM anon, authenticated`.

#### `186_f30_credits.sql`

```sql
CREATE TABLE IF NOT EXISTS public.credit_buckets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('plan','upgrade','topup','trial','adjustment')),
  granted integer NOT NULL CHECK (granted > 0),
  remaining integer NOT NULL CHECK (remaining >= 0 AND remaining <= granted),
  ref text NOT NULL CHECK (length(ref) BETWEEN 1 AND 200),
  period_start timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT credit_buckets_ref UNIQUE (account_id, source, ref)
);
CREATE INDEX IF NOT EXISTS credit_buckets_live_idx ON public.credit_buckets (account_id, expires_at) WHERE remaining > 0;

CREATE TABLE IF NOT EXISTS public.credit_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  brand_key text REFERENCES public.customer_brands(brand_key) ON DELETE SET NULL,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  credits integer NOT NULL CHECK (credits > 0),
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held','debited','released')),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 300),
  subject_kind text CHECK (subject_kind IS NULL OR subject_kind IN ('job','scan_job','explore_run','site_audit','rank_check_run','content_job')),
  subject_id text CHECK (subject_id IS NULL OR length(subject_id) <= 200),
  allocations jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{bucket_id, credits}]
  debited_credits integer CHECK (debited_credits IS NULL OR debited_credits >= 0),
  reason text CHECK (reason IS NULL OR length(reason) <= 200),
  expires_at timestamptz NOT NULL,                  -- orphan deadline while unattached
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT credit_holds_idem UNIQUE (account_id, idempotency_key),
  CONSTRAINT credit_holds_closed CHECK ((status = 'held') = (closed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS credit_holds_open_idx ON public.credit_holds (created_at) WHERE status = 'held';
CREATE INDEX IF NOT EXISTS credit_holds_subject_idx ON public.credit_holds (subject_kind, subject_id) WHERE subject_kind IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.credit_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  brand_key text,
  kind text NOT NULL CHECK (kind IN ('grant','hold','debit','release','expire','adjust')),
  credits integer NOT NULL CHECK (credits >= 0),   -- magnitude
  available_delta integer NOT NULL,                 -- signed change of the available balance
  bucket_id uuid,
  hold_id uuid,
  action text,
  ref text,
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS credit_ledger_account_idx ON public.credit_ledger (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.billing_included_scans (
  brand_key text NOT NULL REFERENCES public.customer_brands(brand_key) ON DELETE CASCADE,
  week_start date NOT NULL,
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  scan_job_id uuid NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('weekly','trial')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, week_start)
);
```
Ledger convention: `hold` −n, `release` +n, `debit` 0 (records the final amount), `grant` +n, `expire` −n, `adjust` ±n. Usage = Σ `credits` of `debit` rows.

Functions (all `SECURITY DEFINER`-free, `SET search_path = public`, `REVOKE EXECUTE … FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE … TO service_role`):

| Function | Returns | Behaviour |
|---|---|---|
| `billing_grant_credits(p_account uuid, p_source text, p_credits integer, p_ref text, p_expires_at timestamptz, p_period_start timestamptz DEFAULT NULL, p_note text DEFAULT NULL)` | `jsonb {bucket_id, created}` | Insert bucket ON CONFLICT (account, source, ref) DO NOTHING; ledger `grant` only when created. `p_credits <= 0` → exception. |
| `billing_adjust_credits(p_account uuid, p_delta integer, p_note text, p_ref text)` | `jsonb {available}` | Positive: grant `adjustment` bucket expiring in 12 months. Negative: remove from live buckets (top-ups last), never below 0; ledger `adjust`. Note ≥ 5 chars. |
| `billing_hold_credits(p_account uuid, p_brand text, p_action text, p_credits integer, p_idempotency text, p_subject_kind text DEFAULT NULL, p_subject_id text DEFAULT NULL, p_orphan_seconds integer DEFAULT 1800)` | `jsonb {granted, hold_id, existing, available, reason?}` | Lock account row `FOR UPDATE`. Existing `(account, idempotency)` → `{granted: status='held', existing: true, hold_id}`. Available = Σ remaining of buckets with `expires_at > now()`. If < credits → `{granted:false, reason:'insufficient_credits', available}`. Else allocate (order: `source <> 'topup'` first, then `expires_at`, then `created_at`), decrement buckets, insert hold (expires_at = now() + orphan seconds; attached holds ignore it), ledger `hold`. |
| `billing_attach_hold(p_hold uuid, p_subject_kind text, p_subject_id text)` | `boolean` | Sets subject on a `held` hold; false otherwise. |
| `billing_settle_hold(p_hold uuid, p_credits_used integer, p_reason text DEFAULT NULL)` | `jsonb {status, debited, released}` | Lock hold; non-held → return current state (idempotent). `used = clamp(p_credits_used, 0, credits)`. Return `credits − used` to allocations in reverse order (credits returned to a bucket with `expires_at <= now()` are written as `release` then `expire`). Ledger `debit` (if used > 0) and `release` (if returned > 0). Status `debited` if used > 0 else `released`. |
| `billing_claim_included_scan(p_brand text, p_scan_job uuid, p_week_start date, p_trial boolean)` | `boolean` | Trial: lock account; if `trial_scan_used`… *(see note)*. Insert `billing_included_scans` ON CONFLICT DO NOTHING; true when inserted. |
| `billing_settle_subject_holds(p_limit integer DEFAULT 200)` | `jsonb {debited, released, unclaimed}` | For held holds: by subject kind read the terminal state (map below) and call settle; unattached holds past `expires_at` → release reason `orphaned`; then delete `billing_included_scans` rows whose scan is `failed`/`cancelled` with 0 delivered answers (`unclaimed`). |
| `billing_expire_credits(p_now timestamptz DEFAULT now())` | `integer` | Zero `remaining` of buckets with `expires_at <= p_now`, ledger `expire`. |
| `billing_account_balance(p_account uuid)` | `jsonb {available, held, plan_remaining, topup_remaining, next_expiry}` | `held` = Σ credits of held holds. |

**Note on the trial flag:** add `trial_scan_used boolean NOT NULL DEFAULT false` to `billing_accounts` in 185. `billing_claim_included_scan(..., p_trial => true)` sets it true in the same transaction and refuses (false) when already true; it inserts the row with `kind='trial'`. The sweeper's un-claim resets `trial_scan_used = false` when it deletes a `trial` row.

**Subject terminal map** (the DB worker confirms each status set against the migrations and records it in the handoff):
- `job` → `public.jobs.status`: `completed`/`partial` → debit all; `failed`/`cancelled` → release.
- `scan_job` → `public.scan_jobs.status`: `complete` → debit all; `failed`/`cancelled` → debit `floor(credits × delivered / total)` where delivered/total come from `probe_observations` rows of that `job_id` (delivered = states that produced a stored answer or a measured "no answer"; total = all rows); if total = 0 → release.
- `explore_run` → `explore_runs.status`; `site_audit` → `site_audits.status`; `rank_check_run` → `rank_check_runs.status`; `content_job` → the content-draft job table's status. Success/partial → debit; failed/cancelled → release.

#### `187_f30_lifecycle.sql`

| Function / trigger | Behaviour |
|---|---|
| `billing_attach_workspace(p_brand text, p_owner uuid)` → `uuid` | Ensure account for owner (`INSERT … ON CONFLICT (owner_user_id) DO NOTHING`), insert `billing_account_workspaces` ON CONFLICT DO NOTHING, recompute slots; return account id. |
| trigger `billing_on_owner_membership` AFTER INSERT ON `customer_brand_memberships` FOR EACH ROW WHEN (NEW.role = 'owner') | `PERFORM billing_attach_workspace(NEW.brand_key, NEW.user_id)` only if the brand has no account row. |
| `billing_account_for_brand(p_brand text)` → `uuid` | Existing row → account; else earliest owner membership (by `created_at` if the column exists, else `user_id`) → `billing_attach_workspace`; no owner → NULL. |
| `billing_set_slot_states(p_account uuid)` → `void` | Keep currently `active` workspaces active while count ≤ `brands` (oldest first if over); fill free slots with the oldest `over_limit`. |
| `billing_choose_active_brands(p_account uuid, p_brands text[])` → `void` | All keys must belong to the account and count ≤ `brands`; listed → active, others → over_limit. |
| `billing_apply_subscription_charge(p_provider_subscription_id text, p_payment_id text, p_amount_minor bigint, p_tax_minor bigint, p_currency text, p_method text, p_period_start timestamptz, p_period_end timestamptz)` → `jsonb {duplicate, account_id, granted}` | Lock subscription + account. Payment already recorded → `{duplicate:true}`. Insert payment (`subscription_charge`). If account `pending_effective_at <= p_period_start`: copy pending → brands/credits, clear pending. Else take brands/credits from the subscription row. Set `status='active'`, `billing_mode='subscription'`, `billing_interval='month'`, currency, `price_minor`, `tax_minor`, period, `cancel_at_period_end=false` unless the subscription has `cancel_at_cycle_end`. Expire remaining `plan`/`upgrade` buckets whose `expires_at <= p_period_end` and `period_start < p_period_start`; grant `plan` bucket ref `sub:<payment_id>` expiring `p_period_end` (skip when credits = 0). Slots recomputed. |
| `billing_apply_order_paid(p_order uuid, p_payment_id text, p_method text)` → `jsonb {duplicate, account_id, kind}` | Lock order; `paid` → duplicate. Insert payment (`order`), mark order `paid`/`applied_at`. By kind: **first_period** — status active, mode invoice, interval/currency/brands/credits from `apply`, period `now()` → +1 month or +1 year, `next_grant_at` = start + 1 month for a year, grant `plan` (1 month of credits, ref `order:<id>:m0`, expiry = min(start + 1 month, period end)). **renewal** — period from old end → +interval (or from now if already past), apply pending, grant like first_period. **upgrade** — `brands`/`credits_per_month` = apply values, grant `upgrade` bucket `extraCredits` (if > 0) expiring `current_period_end`, ref `order:<id>`. **topup** — grant `topup` ref `order:<id>` expiring now + 12 months. Slots recomputed. |
| `billing_monthly_grants(p_now timestamptz DEFAULT now())` → `integer` | Accounts with `status IN ('active','past_due','comped')` and `next_grant_at <= p_now` (and for paid annual `next_grant_at < current_period_end`): expire previous `plan` buckets, grant `plan` ref `grant:<yyyy-mm-dd of next_grant_at>` expiring next_grant_at + 1 month, advance `next_grant_at` by 1 month. |
| `billing_account_spend(p_default_since timestamptz)` → `TABLE(account_id uuid, spent_usd numeric)` | Σ `spend_ledger.accounted_usd` of the account's workspaces since `coalesce(current_period_start, p_default_since)`. |

#### `188_f30_float_and_email.sql`

```sql
CREATE TABLE IF NOT EXISTS public.provider_balance_snapshots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('dataforseo','openrouter')),
  ok boolean NOT NULL,
  balance_usd numeric(12,6),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_balance_snapshots_latest_idx ON public.provider_balance_snapshots (provider, fetched_at DESC);

CREATE TABLE IF NOT EXISTS public.billing_alerts (
  alert_key text PRIMARY KEY CHECK (length(alert_key) <= 100),
  state text NOT NULL CHECK (length(state) <= 50),
  last_sent_at timestamptz
);
```
Plus: extend the `email_outbox.template` CHECK (drop and re-add, keeping every existing value) with `billing_payment_failed`, `billing_credits_low`, `billing_renewal_due`, `billing_float_low`. RLS on both new tables.

189 is reserved for review fixes.

### 6.2 Server modules

Shared pure modules (client- and server-safe; no Node-only imports):

**`src/shared/billing/plans.ts`**
```ts
export const BILLING = { unitUsd: 10, baseUsd: 50, brandUsd: 30, baseCredits: 1000, creditBlock: 1000, creditBlockUsd: 10,
  minBrands: 1, maxBrands: 10, minCredits: 1000, maxCredits: 20000, questionsPerBrand: 30, annualMonthsCharged: 10,
  topupBlockCredits: 1000, topupBlockUsd: 10, maxTopupBlocks: 20, topupExpiryMonths: 12, gstRate: 0.18,
  rbiAutoDebitLimitPaise: 1_500_000, defaultInrUnitPaise: 88_000, invoiceGraceDays: 3, renewalNoticeDays: 7 } as const;
export type Currency = "INR" | "USD";
export type BillingInterval = "month" | "year";
export type BillingMode = "subscription" | "invoice";
export type PlanSelection = { brands: number; credits: number };
export type PriceBreakdown = { currency: Currency; interval: BillingInterval; units: number; baseMinor: number; taxMinor: number; totalMinor: number; unitTotalMinor: number; monthlyUsd: number };
export const PRESETS: ReadonlyArray<{ id: "solo" | "research" | "two" | "team" | "agency"; label: string; brands: number; credits: number }>; // Solo 1/1000, Research-heavy 1/4000, Two brands 2/1000, Team 3/3000, Agency 5/4000
export function validateSelection(sel: unknown): PlanSelection;              // AppError 400 invalid_plan
export function monthlyPriceUsd(sel: PlanSelection): number;
export function unitsFor(sel: PlanSelection): number;
export function inrUnitPaise(env?: Record<string, string | undefined>): number; // BILLING_INR_UNIT_PAISE, integer 1000..10_000_000, else default
export function priceFor(sel: PlanSelection, currency: Currency, interval: BillingInterval, env?: Record<string, string | undefined>): PriceBreakdown;
export function billingModeFor(price: PriceBreakdown): BillingMode;          // F30-AC-03
export function prorateMinor(i: { oldTotalMinor: number; newTotalMinor: number; periodStart: Date; periodEnd: Date; now: Date }): number;
export function proratedCredits(i: { oldCredits: number; newCredits: number; periodStart: Date; periodEnd: Date; now: Date }): number;
export function topupPrice(blocks: number, currency: Currency, env?: Record<string, string | undefined>): { blocks: number; credits: number; baseMinor: number; taxMinor: number; totalMinor: number }; // AppError 400 invalid_topup outside 1..20
export function formatMinor(minor: number, currency: Currency): string;      // "₹5,192", "$50", "$50.25"
export function addMonthsUtc(d: Date, n: number): Date;                       // clamps to month end
```

**`src/shared/billing/rateCard.ts`**
```ts
export const CREDIT_USD = 0.01;
export const FLOOR_CREDITS_PER_USD = 400;                 // cost ≤ 25% of retail
export type ChargeMode = "sync" | "job" | "custom" | "none";
export type UsageGroup = "scans" | "explorer" | "research" | "ranks" | "audits" | "local" | "questions" | "content";
export type RateEntry = { action: string; mode: ChargeMode; group: UsageGroup; label: string; display: string; credits: (i: { quote: { totalUsd: number; units: Array<{ key: string; count: number }>; engineAnswers?: Record<string, number> }; input: unknown }) => number };
export const SCAN_ENGINE_CREDITS: Readonly<Record<string, number>>;     // aio 1, ai_mode 1, chatgpt 1, gemini 1, perplexity 10; unknown engine → 10
export const EXPLORE_MODEL_CREDITS: Readonly<Record<string, number>>;  // keys = the model ids exploreRun.ts accepts: ChatGPT 40, Gemini 50, Perplexity 20
export const RATE_CARD: Readonly<Record<string, RateEntry>>;            // one entry per registered priced action (29 today)
export function floorCredits(totalUsd: number): number;                 // ceil(totalUsd × 400 − 1e-9), min 0
export function rateFor(action: string): RateEntry | null;
export function scanAnswerCredits(engineAnswers: Record<string, number>): number;
export function rateCardRows(): Array<{ action: string; label: string; group: UsageGroup; display: string }>; // for the billing page
```
Entries (mode · credits): `ai_visibility.scan.run` custom · Σ answers × engine rate · `ai_visibility.schedule.save` none · 0 · `keywords.research.run` sync · max(30, floor) · `keywords.serp.run` sync · max(depth ≥ 100 ? 7 : 2, floor) · `keywords.metrics_refresh.run` job · max(1, floor) · `keywords.clustering.run` job · max(5, floor) · `domain.lookup.run` sync · max(15, floor) · `domain.keywords.page`, `domain.pages.page` sync · max(1, floor) · `domain.competitors.run` sync · max(20, floor) · `local.profile.lookup` sync · max(3, floor) · `local.listings.search`, `local.reviews.collect`, `local.updates.collect`, `local.questions.collect`, `local.serp.search` sync · max(2, floor) · `local.grid.run` sync · max(5, floor) · `questions.setup.run` job · 50 · `questions.generate.run` sync · max(10, floor) · `questions.research.run` sync · max(100, floor) · `backlinks.lookup.run` sync · max(35, floor) · `backlinks.page` sync · max(1, floor) · `backlinks.expand_domain` sync · max(5, floor) · `backlinks.snapshots.track` none (each scheduled snapshot is charged custom at tick time: max(5, floor)) · `site_audit.run` custom · 40 if `lighthouse_checks` unit > 0 + 2 × `rendered_pages` · `rank_tracking.check.run` custom · checks × (input.method === "queued" ? 1 : 2) · `rank_tracking.config.save` none · `rank_tracking.suggestions.run` sync · max(10, floor) · `rank_tracking.metrics.run` sync · max(1, floor) · `ai_visibility.explore.run` custom · Σ rates of `quote.billableModels` (the models the run asks; a model skipped for the country or answered from a reused answer costs 0; quotes without `billableModels` fall back to ceil(Σ model rates × (models − reused) / models)) · `content.draft.run` custom · 60.

**`src/shared/billing/providerBudget.ts`**
```ts
export const COSTS = { dfsAnswerUsd: 0.0012, cheapEngines: 4, retryBuffer: 1.25, weeksPerMonth: 4.33, creditCostCapUsd: 0.0025, defaultPerplexityUsd: 0.0055 } as const;
export function perplexityAnswerUsd(env?: Record<string, string | undefined>): number;  // BILLING_PERPLEXITY_ANSWER_USD (0 < x ≤ 1) else 0.0055
export function brandScanBudgetUsd(env?: Record<string, string | undefined>): { totalUsd: number; dataforseoUsd: number; openrouterUsd: number }; // ≈ 1.672
export function providerBudget(i: { brands: number; creditsPerMonth: number; topupCredits?: number; env?: Record<string, string | undefined> }): { scansUsd: number; creditsUsd: number; totalUsd: number; byPool: { dataforseo: number; openrouter: number } };
export function monthlyCapUsd(i: { brands: number; creditsPerMonth: number; topupCredits: number; env?: Record<string, string | undefined> }): number; // per workspace: 2 × brand scan budget + credits × 0.0025, rounded up to cents
export type PoolStatus = "ok" | "low" | "short" | "unknown";
export function coverage(i: { balances: { dataforseo: number | null; openrouter: number | null }; committed: { dataforseo: number; openrouter: number }; minHeadroomUsd: number }): { pools: Array<{ provider: "dataforseo" | "openrouter"; balanceUsd: number | null; committedUsd: number; headroomUsd: number | null; status: PoolStatus }>; shortfall: boolean };
export function plansCoverable(headroomUsd: number, sel: { brands: number; credits: number }, env?: Record<string, string | undefined>): number; // floor(headroom / budget.totalUsd), ≥ 0
```

Server modules (`src/server/billing/`, relative imports with extensions, erasable TS only):

**`accounts.ts`** (account store; used by every other billing module)
```ts
export type AccountStatus = "trial" | "active" | "past_due" | "halted" | "cancelled" | "comped" | "exempt";
export type BillingAccount = { id: string; ownerUserId: string; status: AccountStatus; billingMode: BillingMode | null; currency: Currency | null; interval: BillingInterval | null; brands: number; creditsPerMonth: number; priceMinor: number | null; taxMinor: number | null; currentPeriodStart: string | null; currentPeriodEnd: string | null; nextGrantAt: string | null; pendingBrands: number | null; pendingCredits: number | null; pendingEffectiveAt: string | null; reauthSubscriptionId: string | null; cancelAtPeriodEnd: boolean; trialScanUsed: boolean; billingEmail: string | null; billingName: string | null; billingCountry: string | null; gstin: string | null; compNote: string | null; creditsLowNotifiedAt: string | null; createdAt: string; updatedAt: string };
export type CreditBalance = { available: number; held: number; planRemaining: number; topupRemaining: number; nextExpiry: string | null };
export function createAccountStore(admin: SupabaseClient): {
  accountIdForBrand(brandKey: string): Promise<string | null>;         // rpc billing_account_for_brand
  get(accountId: string): Promise<BillingAccount | null>;
  getByOwner(userId: string): Promise<BillingAccount | null>;
  update(accountId: string, patch: Record<string, unknown>): Promise<void>;   // snake_case columns
  workspaces(accountId: string): Promise<Array<{ brandKey: string; displayName: string; slotState: "active" | "over_limit"; attachedAt: string }>>;
  slotFor(brandKey: string): Promise<"active" | "over_limit" | null>;
  chooseActiveBrands(accountId: string, brandKeys: string[]): Promise<void>;
  setSlotStates(accountId: string): Promise<void>;
  balance(accountId: string): Promise<CreditBalance>;
  grant(i: { accountId: string; source: "plan" | "upgrade" | "topup" | "trial" | "adjustment"; credits: number; ref: string; expiresAt: string; periodStart?: string | null; note?: string }): Promise<{ bucketId: string; created: boolean }>;
  adjust(i: { accountId: string; delta: number; note: string; ref: string }): Promise<{ available: number }>;
  hold(i: { accountId: string; brandKey: string; action: string; credits: number; idempotencyKey: string; subject?: { kind: SubjectKind; id: string } | null }): Promise<{ granted: boolean; holdId: string | null; existing: boolean; available: number; reason?: "insufficient_credits" }>;
  attach(holdId: string, subject: { kind: SubjectKind; id: string }): Promise<boolean>;
  settle(holdId: string, creditsUsed: number, reason?: string): Promise<{ status: "debited" | "released" | "held"; debited: number; released: number }>;
  claimIncludedScan(i: { brandKey: string; scanJobId: string; weekStart: string; trial: boolean }): Promise<boolean>;
  settleSubjectHolds(limit?: number): Promise<{ debited: number; released: number; unclaimed: number }>;
  expireCredits(now?: Date): Promise<number>;
  monthlyGrants(now?: Date): Promise<number>;
  usage(accountId: string, sinceIso: string): Promise<Array<{ action: string; credits: number }>>;   // Σ debit rows by action
  recentLedger(accountId: string, limit: number): Promise<Array<{ kind: string; credits: number; availableDelta: number; action: string | null; brandKey: string | null; note: string | null; createdAt: string }>>;
  listForOps(): Promise<BillingAccount[]>;
  accountSpend(defaultSinceIso: string): Promise<Map<string, number>>;   // rpc billing_account_spend
};
export type SubjectKind = "job" | "scan_job" | "explore_run" | "site_audit" | "rank_check_run" | "content_job";
```

**`state.ts`**
```ts
export type BillingState =
  | { managed: false }
  | { managed: true; accountId: string; account: BillingAccount; slot: "active" | "over_limit"; balance: CreditBalance; canSpend: boolean };
// managed = isFeatureEnabled("billing", brandKey) && account exists && status !== "exempt"
// canSpend = slot === "active" && status in (active, past_due, comped)
export async function getBillingState(admin: SupabaseClient, brandKey: string, deps?: { env?: Record<string, string | undefined>; isFeatureEnabled?: (name: "billing", brandKey: string) => Promise<boolean>; store?: ReturnType<typeof createAccountStore> }): Promise<BillingState>;
export function weekStartUtc(d: Date): string;   // ISO Monday, "YYYY-MM-DD"
```

**`credits.ts`**
```ts
export type QuoteCredits = { required: number; included: boolean; includedReason: "weekly_scan" | "trial_scan" | "first_setup" | null; available: number; sufficient: boolean; status: AccountStatus;
  blocked: null | { code: "subscription_required" | "brand_slot_required" | "insufficient_credits"; message: string; recovery: string } };
export type CreditCharge = { holdId: string; credits: number; complete(): Promise<void>; refund(reason: string): Promise<void>; attach(subject: { kind: SubjectKind; id: string }): Promise<void> };
export async function computeQuoteCredits(i: { admin: SupabaseClient; brandKey: string; action: string; input: unknown; quote: PriceQuote; env: Record<string, string | undefined>; now: Date; state?: BillingState }): Promise<QuoteCredits | null>; // null when not managed
export function creditsRefusal(qc: QuoteCredits): AppError;  // 402 with qc.blocked code/message/recovery, details {required, available}
export async function beginCharge(admin: SupabaseClient, i: { brandKey: string; accountId: string; action: string; credits: number; idempotencyKey: string; subject?: { kind: SubjectKind; id: string } | null }): Promise<CreditCharge | null>; // null when credits === 0; AppError 402 insufficient_credits when refused
export async function startScanCharge(admin: SupabaseClient, i: { brandKey: string; scanJobId: string; engineAnswers: Record<string, number>; questions: number; now: Date; env: Record<string, string | undefined>; state?: BillingState }): Promise<{ managed: boolean; included: boolean; credits: number; charge: CreditCharge | null }>; // claims included allowance, holds the rest with subject scan_job; 402 on refusal (caller releases its spend hold)
```
Copy (exact): `subscription_required` — "Your plan is not active." / recovery "Choose a plan in Settings → Billing to keep running this."; trial with the included scan used — same code, message "Your free scan has been used." · `brand_slot_required` — "This workspace is not covered by your plan." / "Add a brand to your plan or choose it as an active brand in Settings → Billing." · `insufficient_credits` — "You need {required} credits for this. You have {available}." / "Buy more credits or raise your monthly credits in Settings → Billing."

Included logic in `computeQuoteCredits` for `ai_visibility.scan.run`: trial and `trialScanUsed=false` → included (`trial_scan`, required 0); else if no `billing_included_scans` row for (brand, this week) → included part covers `min(questions, 30)` per engine: required = Σ engine rate × max(0, questions − 30) (`weekly_scan`); else required = Σ engine rate × answers. `questions.setup.run`: required 0 with `first_setup` when the brand has no completed `questions.setup` job. For `custom`/`none` entries `computeQuoteCredits` still returns the number (UI shows it); only `sync`/`job` entries get a charge from `requireApprovedPrice`.

**`spendLimits.ts`**
```ts
export async function syncSpendLimits(admin: SupabaseClient, accountId: string, env?: Record<string, string | undefined>): Promise<{ updated: number }>; // F30-AC-23; skips status exempt
```

**`creditJobs.ts`** — `definePeriodic({ name: "billing.credits", everySeconds: 60, run })` enqueues system job `billing.credits.tick` (dedupe per minute) whose handler (`DB_STEP`s): `settleSubjectHolds(500)`, `expireCredits()`, `monthlyGrants()`, then `syncSpendLimits` for accounts whose grants changed. Exports `registerBillingCreditJobs()` and self-registers on import.

Changes to existing files (owned by the credits worker):
- `src/shared/pricing.ts`: `priceQuoteSchema` gains optional `credits` (loose object matching `QuoteCredits`) — unmanaged quotes stay identical.
- `src/shared/pricing/pricedActions.ts`: `quote()` attaches `credits` when `computeQuoteCredits` returns non-null. `requireApprovedPrice(key, ctx, rawInput, maxUsd, opts?: { idempotencyKey?: string; charge?: boolean })` → `{ quote, approvedMaxUsd, source, credits: QuoteCredits | null, charge: CreditCharge | null }`: after the existing checks, `quote.credits?.blocked` → throw `creditsRefusal`; when the entry mode is `sync`/`job`, `opts.charge !== false` and `required > 0` → `beginCharge` with `idempotencyKey = opts.idempotencyKey ?? \`${key}:${randomUUID()}\``. `PricedActionEstimateResult` gains optional `engineAnswers?: Record<string, number>`.
- `src/shared/pricing/actions/scanRun.ts`: return `engineAnswers` (engine name → answers) from the estimate.
- `src/server/features/names.ts`: `billing: { spend: [] }`; `src/server/features/clientFeatures.ts`: append `"billing"`.

**Razorpay (`src/server/billing/razorpay/`)**
- `config.ts`: `razorpayConfig(env): { keyId: string; keySecret: string; webhookSecret: string; mode: "test" | "live" } | null` (null unless `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` are all set; mode from the key id prefix `rzp_live_`).
- `signature.ts`: `hmacHex(secret, message)`, `safeEqualHex(a, b)`, `verifyWebhookSignature(rawBody: string, signature: string | null, secret: string): boolean`, `verifySubscriptionPayment(i: { paymentId; subscriptionId; signature; keySecret }): boolean`, `verifyOrderPayment(i: { orderId; paymentId; signature; keySecret }): boolean` (node:crypto `createHmac('sha256')`, `timingSafeEqual`).
- `client.ts`: `createRazorpayClient(cfg, deps?: { fetch?: typeof fetch; timeoutMs?: number; baseUrl?: string })` → `{ createPlan, createSubscription, fetchSubscription, updateSubscription, cancelSubscription, createOrder, fetchPayment, createPaymentLink }` against `https://api.razorpay.com/v1` with Basic auth, 20 s timeout, **no retries** on POST/PATCH. Errors: `RazorpayError extends AppError` — 400/404/409 from Razorpay → `AppError(502, "payment_provider_rejected")` with `details.providerCode`; 401/403 → `AppError(503, "payment_provider_unavailable")`; network/5xx/timeout → `AppError(502, "payment_provider_error")`. Never include the response body in the customer message; never log keys or full payloads.
- `plans.ts`: `ensureProviderPlan(admin, client, i: { currency: Currency; unitAmountMinor: number }): Promise<string>` → plan key `monthly:<currency>:<unitAmountMinor>`, creates the Razorpay plan (`period: "monthly", interval: 1, item: { name: "Perceev plan unit", amount, currency, description: "One $10 plan unit per month" }`) when missing and stores it; returns `provider_plan_id`.

**`lifecycle.ts`** (customer flows; every function takes `(admin, i)` with `i.env` and optional `i.razorpay` client for tests)
```ts
export type CheckoutOptions =
  | { kind: "subscription"; keyId: string; subscriptionId: string; amountMinor: number; currency: Currency; name: string; description: string; prefill: { email: string | null; name: string | null } }
  | { kind: "order"; keyId: string; orderId: string; amountMinor: number; currency: Currency; name: string; description: string; prefill: { email: string | null; name: string | null } }
  | { kind: "none"; applied: true };          // e.g. an upgrade with nothing left to pay
export async function getOverview(admin, i: { userId: string; email: string | null; brandKey: string; role: "owner" | "member"; env }): Promise<BillingOverview>;
export async function startCheckout(admin, i: { userId; email; brandKey; input: { brands: number; credits: number; interval: BillingInterval; currency: Currency; billingName?: string | null; billingCountry: string; gstin?: string | null; idempotencyKey: string }; env; razorpay? }): Promise<CheckoutOptions>;
export async function confirmCheckout(admin, i: { userId; brandKey; payload: { kind: "subscription"; subscriptionId: string; paymentId: string; signature: string } | { kind: "order"; orderId: string; paymentId: string; signature: string }; env; razorpay? }): Promise<BillingOverview>;
export async function changePlan(admin, i: { userId; email; brandKey; input: { brands: number; credits: number; idempotencyKey: string }; env; razorpay?; now?: Date }): Promise<{ checkout: CheckoutOptions | null; scheduled: { brands: number; credits: number; effectiveAt: string } | null }>;
export async function cancelPlan(admin, i: { userId; brandKey; env; razorpay? }): Promise<BillingOverview>;
export async function startTopup(admin, i: { userId; email; brandKey; blocks: number; idempotencyKey: string; env; razorpay? }): Promise<CheckoutOptions>;
export async function chooseBrands(admin, i: { userId; brandKey; activeBrandKeys: string[] }): Promise<BillingOverview>;
export async function scheduleRenewalQuantity(admin, i: { accountId: string; env; razorpay? }): Promise<void>; // card: PATCH cycle_end; upi/emandate (payment_method not "card"): replacement subscription start_at = current_end, store reauth_subscription_id + short_url
export async function applyCapturedPayment(admin, i: { accountId?: string; payment: RzpPayment; subscription?: RzpSubscription | null; env }): Promise<void>; // shared by confirm, webhook, reconcile
```
Rules: only the account owner may start checkout/change/cancel/top-up/choose brands → 403 `billing_owner_only` ("Only {maskedEmail} can change billing for this workspace."); `purchases_paused` → 503 ("New purchases are paused for a moment. Try again later."); not configured → 503 `billing_not_configured`; existing live subscription on checkout → 409 `already_subscribed`; checkout re-uses an unpaid `created` subscription/order of the same selection made < 30 min ago (no duplicate Razorpay objects); USD + payment in subscription mode requires an international card — note shown in UI; `billingCountry === "IN"` forces `currency = "INR"`.
`BillingOverview` is the `GET /api/customer/billing` response (§6.5).

**`webhook.ts`**: `handleRazorpayWebhook(admin, i: { rawBody: string; signature: string | null; eventId: string | null; env; razorpay? }): Promise<{ status: number; body: Record<string, unknown> }>` implementing F30-AC-18/19/21 (events → `applyCapturedPayment`, status updates, `syncSpendLimits`, emails via `notify.ts`). Missing event id → use `sha256(rawBody)` as the id.

**`notify.ts`**: `notifyPaymentFailed(admin, accountId, stage: "retrying" | "halted", env)`, `notifyCreditsLow(admin, accountId, env)` (available < 10% of `credits_per_month`, once per period via `credits_low_notified_at`), `notifyRenewalDue(admin, accountId, link: string, env)`, `notifyFloatLow(admin, summary, env)` (to `BILLING_ALERT_USER_ID`; skipped when unset). All through `enqueueEmail` with dedupe keys `billing:<template>:<account|pool>:<period or 6h bucket>`.

**`float.ts`**: `fetchProviderBalances(deps?)` → `{ dataforseo: { ok, balanceUsd, errorCode }, openrouter: {…} }` (DataForSEO via existing `fetchUserData()` `money.balance`; OpenRouter `GET {LLM_BASE_URL}/credits` → `data.total_credits − data.total_usage`, bearer `LLM_API_KEY`, 10 s timeout; errors → `ok:false` with a code, never a body); `computeAllocation(admin, env, now)` → per-account rows `{ accountId, ownerEmail, status, billingMode, currency, interval, brands, creditsPerMonth, priceMinor, periodEnd, creditsAvailable, budgetUsd, spentUsd, remainingUsd, workspaces }` for accounts with status in (active, past_due, comped) plus totals; `evaluateFloat(admin, env, now)` → snapshot, coverage, auto-pause/unpause, alert.

**`jobs.ts`** (ops/lifecycle periodics; self-registers):
- `billing.balances` every 600 s → `evaluateFloat`; also prunes snapshots older than 90 days.
- `billing.renewals` every 900 s → invoice-mode accounts within `renewalNoticeDays` of period end without a renewal order: create `renewal` order + Razorpay payment link (idempotency `renewal:<account>:<period_end>`), `notifyRenewalDue`; invoice-mode unpaid `invoiceGraceDays` after period end → `halted`; any account with `cancel_at_period_end` past period end → `cancelled`; `notifyCreditsLow` sweep; `syncSpendLimits` for changed accounts.
- `billing.reconcile` every 3600 s → subscriptions in `created/authenticated/active/pending/halted` not updated for 6 h: `fetchSubscription` and apply status.

**`ops.ts`**: `getOpsBilling(admin, env)` (GET body §6.5), `setControls`, `grantCredits`, `setComp`, `resyncAccount`.

**Email templates** (`src/server/email/types.ts`, `templates.ts`, `config.ts`): `billing_payment_failed` {stage, planLabel, actionUrl}, `billing_credits_low` {available, actionUrl}, `billing_renewal_due` {amount, dueDate, payUrl}, `billing_float_low` {provider, headroom}; Loops IDs `LOOPS_TX_BILLING_PAYMENT_FAILED_ID`, `LOOPS_TX_BILLING_CREDITS_LOW_ID`, `LOOPS_TX_BILLING_RENEWAL_DUE_ID`, `LOOPS_TX_BILLING_FLOAT_LOW_ID`; category `billing` (always sent; transactional).

### 6.3 Jobs

| Kind / periodic | Every | Steps | Notes |
|---|---|---|---|
| `billing.credits` → `billing.credits.tick` | 60 s | settle subject holds, expire credits, monthly grants, sync caps | DB only |
| `billing.balances` → `billing.balances.tick` | 600 s | fetch balances (READ_STEP), evaluate (DB_STEP) | free reads |
| `billing.renewals` → `billing.renewals.tick` | 900 s | invoice renewals (Razorpay POST = SINGLE_ATTEMPT per account), halts, cancels, credits-low | |
| `billing.reconcile` → `billing.reconcile.tick` | 3600 s | fetch subscriptions (READ_STEP), apply (DB_STEP) | |

All four modules are appended to `src/server/jobs/kinds.ts`.

### 6.4 Provider calls and cost

Razorpay API (`https://api.razorpay.com/v1`, Basic `key_id:key_secret`): `POST /plans`, `POST /subscriptions` (`plan_id, total_count: 120, quantity, customer_notify: 1, notes`, optional `start_at`), `GET /subscriptions/:id`, `PATCH /subscriptions/:id` (`quantity, schedule_change_at: "cycle_end"`), `POST /subscriptions/:id/cancel` (`cancel_at_cycle_end: 1`), `POST /orders` (`amount, currency, receipt: <billing_orders.id>, notes`), `GET /payments/:id`, `POST /payment_links` (`amount, currency, description, customer, notify:{email:true, sms:false}, reminder_enable: true, reference_id: <billing_orders.id>, expire_by, notes`). Razorpay charges its own fees; no Perceev metering. Fixtures: `tests/fixtures/f30/razorpay/*.json` (hand-written from the documented entity shapes; never recorded with real keys).

Balance reads: DataForSEO `GET /v3/appendix/user_data` (free), OpenRouter `GET /api/v1/credits` (free). Not metered.

### 6.5 API routes

All customer routes: `requireWorkspace(request, { brandKey })`, flag `billing` (404 `feature_unavailable` when off), `Cache-Control: no-store`, zod strict bodies, contracts in `src/server/billing/billing.contract.ts`.

| Method & path | Body / query | Response |
|---|---|---|
| `GET /api/customer/billing?brand_key=` | — | `BillingOverview` (below) |
| `POST /api/customer/billing/checkout` | `{ brand_key, brands, credits, interval, currency, billingName?, billingCountry, gstin?, idempotencyKey }` | `{ checkout: CheckoutOptions }` |
| `POST /api/customer/billing/confirm` | `{ brand_key, kind: "subscription"\|"order", subscriptionId?, orderId?, paymentId, signature }` | `{ overview: BillingOverview }` |
| `POST /api/customer/billing/change` | `{ brand_key, brands, credits, idempotencyKey }` | `{ checkout: CheckoutOptions \| null, scheduled: {brands, credits, effectiveAt} \| null }` |
| `POST /api/customer/billing/cancel` | `{ brand_key }` | `{ overview }` |
| `POST /api/customer/billing/topup` | `{ brand_key, blocks, idempotencyKey }` | `{ checkout }` |
| `PUT /api/customer/billing/brands` | `{ brand_key, activeBrandKeys: string[] }` | `{ overview }` |
| `GET /api/customer/billing/usage?brand_key=&range=period\|30d` | — | `{ groups: [{group, label, credits}], recent: [{kind, credits, action, label, brandKey, createdAt}], totalCredits }` |
| `POST /api/billing/razorpay/webhook` | raw Razorpay JSON | `{ ok: true }` / `{ ignored: true }`; 401 bad signature; 500 retry |
| `GET /api/ops/billing` | — | ops body (below) |
| `POST /api/ops/billing/balances/refresh` | — | `{ float }` |
| `PUT /api/ops/billing/controls` | `{ purchasesPaused: boolean, reason?: string }` | `{ controls }` |
| `POST /api/ops/billing/accounts/[accountId]/credits` | `{ delta: integer (−1e6..1e6, ≠0), note: string(5..500) }` | `{ available }` |
| `PUT /api/ops/billing/accounts/[accountId]/comp` | `{ status: "comped"\|"exempt"\|"trial", brands?, creditsPerMonth?, note }` | `{ account }` |
| `POST /api/ops/billing/accounts/[accountId]/resync` | — | `{ account }` |

`BillingOverview`:
```json
{ "brandKey": "acme", "managed": true, "role": "owner", "isAccountOwner": true, "accountOwnerEmail": "o***@acme.example",
  "status": "active", "billingMode": "subscription", "currency": "INR", "interval": "month",
  "plan": { "brands": 1, "credits": 1000, "priceMinor": 519200, "taxMinor": 79200, "display": "₹5,192 a month" },
  "period": { "start": "2026-12-21T00:00:00.000Z", "end": "2027-01-21T00:00:00.000Z" },
  "pending": null, "cancelAtPeriodEnd": false,
  "credits": { "available": 940, "held": 0, "planRemaining": 940, "topupRemaining": 0, "nextExpiry": "2027-01-21T00:00:00.000Z" },
  "trial": { "scanAvailable": false },
  "workspaces": [{ "brandKey": "acme", "displayName": "Acme", "slotState": "active" }],
  "payments": [{ "id": "…", "createdAt": "…", "kind": "subscription_charge", "amountMinor": 519200, "taxMinor": 79200, "currency": "INR", "status": "captured", "display": "₹5,192" }],
  "checkout": { "available": true, "reason": null, "keyId": "rzp_test_…", "mode": "test", "inrUnitPaise": 88000 },
  "reauthorizeUrl": null }
```
`pending` = `{ brands, credits, effectiveAt, needsReauthorization, reauthorizeUrl }`. Unmanaged → `{ brandKey, managed: false }`. Members get the same body with `isAccountOwner:false` and no `payments`.

Ops body: `{ razorpay: { configured, mode, webhookConfigured, lastWebhookAt, plans: [{planKey, currency, unitAmountMinor}] }, controls: { purchasesPaused, autoPaused, pausedReason }, float: { pools: [{ provider, balanceUsd, fetchedAt, ok, committedUsd, headroomUsd, status }], soloPlansCoverable }, totals: { payingAccounts, mrrUsd }, accounts: [allocation rows] }`.

Perimeter: `{ method: "POST", path: "/api/billing/razorpay/webhook" }` is added to `PUBLIC_EXACT` in `src/server/operatorPerimeter.js`; every new route is listed in `src/server/operatorPerimeter.test.mjs`.

### 6.6 UI

**Settings → Billing** (`src/app/portal/settings/billing/page.tsx`, tab `{ href: "/portal/settings/billing", label: "Billing", flag: "billing" }`; nav item `{ id: "billing", label: "Billing", href: "/portal/settings/billing", icon: CreditCard, flag: "billing" }` in the settings group). Components in `src/components/portal/billing/`, hooks in `src/components/portal/billing/hooks/` (TanStack Query keys added to `src/shared/query/keys.ts` as `billing`).
- **Loading:** skeleton cards. **Error:** `ErrorState` with retry. **Unmanaged:** "Billing is not turned on for this workspace."
- **Plan card** — trial: "Free trial" + "Your free scan: available/used"; active: "{brands} brand(s) · {credits} credits a month · {price}", "Renews {date}" (or "Ends {date}" when cancelling); past_due: warning "We couldn't take your last payment. We'll retry automatically."; halted: destructive alert "Your plan is paused because payments failed." + "Update payment" (re-authorise URL); pending downgrade: "From {date}: {brands} brands · {credits} credits"; needs re-authorisation: "Approve your new amount" link.
- **Credits card** — big number "{available} credits", "{plan} from your plan · {topup} top-up", "Plan credits reset on {date}", usage by group bars (period), link "See usage".
- **Choose your plan** (owner only) — presets row (Solo, Research-heavy, Two brands, Team, Agency), Brands slider 1–10, Credits slider 1,000–20,000 step 1,000, currency toggle (₹ INR / $ USD; INR forced when billing country is India), Monthly / Annual ("2 months free"), live price ("₹5,192 a month incl. 18% GST" / "$50 a month"), the scope list ("{b} brands, 30 questions each, scanned weekly"; "ChatGPT, Gemini, Perplexity, Google AI Overviews · Google AI Mode coming soon"; "{c} credits for research and extra runs"), RBI notice for INR monthly over ₹15,000 ("Above ₹15,000 a month, RBI rules need your approval for every auto-debit, so this plan is billed by a monthly payment link instead."), USD note ("USD plans are charged to an international card."). Buttons: no plan → "Subscribe"; higher → "Upgrade now · pay {prorated} today"; lower → "Schedule change for {date}". Billing details (name, country, GSTIN optional) collected in a dialog before the first checkout.
- **Top up** — blocks 1–20 ("{n} × 1,000 credits · {price}, valid 12 months") → order checkout.
- **Brands** — list of workspaces with active / over-limit badges; owner can pick active brands (checkboxes limited to plan brands) → PUT.
- **Billing history** — table date, description, amount, status.
- **Cancel** — "Cancel plan" → confirm dialog "Your plan stays active until {date}. Credits expire then." 
- Razorpay Checkout: load `https://checkout.razorpay.com/v1/checkout.js` on demand; open with `{ key, subscription_id | order_id, name: "Perceev", description, prefill, theme: { color } , handler → POST /confirm, modal.ondismiss → toast "Payment cancelled" }`; success toast "Payment received. Your plan is active."
- Phone: single column; sliders full width.

**Price dialogs** (`CostReviewDialog`, `PricedActionButton`, `MonthlyProjection`, `ScheduleSettings`, `FirstScanStep`, `ScanCostReview`, `ApprovalCard`): when `quote.credits` exists, replace USD copy with credits copy (F30-AC-28) and show "{available} credits available"; `blocked` → message + recovery + button "Go to billing" (`/portal/settings/billing`). Error code `insufficient_credits`/`subscription_required`/`brand_slot_required` from a run is shown with the same CTA (`src/shared/query/errors.ts` adds `isCreditsRefusal`).

**Usage** (`/portal/usage`): billing-managed → `CreditsUsage` (groups, recent debits); otherwise unchanged.

**Ops** (`/ops/billing`, `src/app/ops/billing/page.tsx` + `src/components/ops/billing/*`): same shell and 401 handling as `/ops/costs`; sections Razorpay connection, Purchases (pause toggle + reason), Provider float (pool cards: balance, committed, headroom, status badge; "Fits {n} more Solo plans"; Refresh button), Accounts table (allocation rows) with row actions Grant credits, Comp/Exempt, Resync.

**Client telemetry** (`src/shared/telemetry/events.ts`, owner `F30`): `billing:page_viewed` {status}, `billing:checkout_started` {kind: subscription|order|topup|upgrade, currency}, `billing:checkout_completed` {kind, currency}.

### 6.7 Permissions, privacy, observability

Account owner: everything. Other workspace owners/members: read summary only. Operator: `/ops/billing` via the operator perimeter. Never log Razorpay keys, signatures, full webhook bodies, card or UPI details; store only ids, amounts, status and method name. Webhook processing errors are logged with event id and code only.

## 7. Code reuse map

| OpenSEO source | Perceev target | Mode | Notes |
|---|---|---|---|
| — | — | — | None. F30 is Perceev-specific. |

## 8. Implementation plan

The owner asked for the whole feature at once; all phases ship in one PR (deviation from one-phase-per-PR, recorded here).

### Phase 1 — Data model and pricing maths
- [x] **P1.T1 Migrations** 185–188 + paperwork (README table, OPERATOR_LEDGER § C, PROD_MIGRATIONS, `EXPECTED_OBJECTS`, `FULL_CATALOG`, `NEVER_WRITABLE` + pinned count, `WRITING_FUNCTIONS`, `tests/customer-uat.sql` F30 block, CI DB step). *Verify:* `node scripts/qa/check-f30-db.mjs` → all PASS on a loopback `_qa` DB.
- [x] **P1.T2 Shared maths** `src/shared/billing/{plans,rateCard,providerBudget}.ts` + tests. *Verify:* `node --test src/shared/billing/*.test.ts`.

### Phase 2 — Credits engine and enforcement
- [x] **P2.T1** `accounts.ts`, `state.ts`, `credits.ts`, `spendLimits.ts`, `creditJobs.ts`, quote/approval changes, flag. *Verify:* `node --test src/server/billing/*.test.ts src/shared/pricing/*.test.ts`.
- [x] **P2.T2** Sync/job callers handle charges (16 sync routes, keywords tool, cluster/refresh/setup routes, assistant approvals `charge:false`) + guard test. 
- [x] **P2.T3** Custom paths: `startCustomerScan`, scheduled scans (skip reasons `subscription_required`, `brand_slot_required`, `insufficient_credits`), explore, site audit, rank checks (`beginRankCheckRun`), backlink snapshot tick, content draft tool.

### Phase 3 — Razorpay
- [x] **P3.T1** `razorpay/{config,signature,client,plans}.ts` + tests with fixtures.
- [x] **P3.T2** `lifecycle.ts`, `webhook.ts`, customer routes, webhook route, contracts, route tests, perimeter.

### Phase 4 — Customer UI
- [x] **P4.T1** Billing page, checkout, credits copy in price dialogs, usage view, registries, telemetry, browser harness `scripts/qa/check-f30-browser.mjs` + fixtures.

### Phase 5 — Operator float, periodics, emails
- [x] **P5.T1** `float.ts`, `jobs.ts`, `notify.ts`, `ops.ts`, ops routes + page, email templates, `.env.example`, `docs/runbooks/billing.md`.

**Checkpoint:** `npm test` (≥ baseline 6,905 tests + new, 0 fail), `npm run typecheck`, `npm run build`, `node scripts/qa/check-f30-db.mjs` on loopback, `node scripts/qa/check-f30-browser.mjs` against a local build, all F30 ACs mapped to tests.

## 9. Test plan

| File | Covers |
|---|---|
| `src/shared/billing/plans.test.ts` | AC-01–04 |
| `src/shared/billing/rateCard.test.ts` | AC-06, AC-07 (registry parity guard) |
| `src/shared/billing/providerBudget.test.ts` | AC-05, AC-23 maths, AC-25 coverage |
| `src/server/billing/credits.test.ts`, `state.test.ts`, `spendLimits.test.ts` | AC-11–13, AC-23 |
| `src/server/billing/chargeCallers.test.mjs` | AC-14 guard |
| `src/server/billing/razorpay/*.test.ts` | signatures, client errors, plan provisioning |
| `src/server/billing/lifecycle.test.ts`, `webhook.test.ts` | AC-16–22 |
| `src/server/billing/*.route.test.mjs` | routes, flag off, owner-only, contracts |
| `src/server/billing/float.test.ts`, `jobs.test.ts` | AC-24–26 |
| `scripts/qa/check-f30-db.mjs` | AC-08–11, AC-15, AC-19, RLS |
| `scripts/qa/check-f30-browser.mjs` | AC-27–29 |

## 10. Rollout and rollback

Env (names only): `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `BILLING_INR_UNIT_PAISE`, `BILLING_PERPLEXITY_ANSWER_USD`, `BILLING_TRIAL_CAP_USD`, `BILLING_FLOAT_MIN_HEADROOM_USD`, `BILLING_PAUSE_ON_SHORTFALL`, `BILLING_ALERT_USER_ID`, `LOOPS_TX_BILLING_*_ID`, `FEATURE_BILLING`, `FEATURE_BILLING_BRANDS`.
Owner steps: apply 185–188; set the three Razorpay secrets (test keys first); in Razorpay Dashboard → Webhooks add `https://<host>/api/billing/razorpay/webhook` with the webhook secret and events listed in AC-18; enable international payments if USD is offered; mark pilot accounts `exempt` in `/ops/billing`; turn on `FEATURE_BILLING=allowlist` for a test workspace, then `on`. Rollback: `FEATURE_BILLING=off` (everything returns to USD caps; data kept).

## 11. Risks and open questions

- Razorpay USD subscriptions need international payments enabled → default: offer USD only when the owner sets it up; INR works without it.
- UPI/e-mandate subscriptions cannot be updated → replacement-subscription flow (AC-20).
- F28 (not built) will add operator plans; when built it must read F30's account status for paid workspaces — cross-spec request.
- Infrastructure cost is not in the provider budget (owner: later).
- Subscription charge amounts are recorded as Razorpay reports them and are not re-validated against plan × quantity (review F30-R2-F4, accepted): Razorpay itself computes the charge from the plan and quantity, and credits are granted from Perceev's own subscription row, never from the amount, so a mismatch cannot grant extra credits.

## 12. Definition of done

All boxes ticked, all ACs covered by passing tests, `npm test`/typecheck/build green, DB and browser harnesses pass locally, `features/README.md` row added, docs (`docs/runbooks/billing.md`, OPERATOR_LEDGER, PROD_MIGRATIONS) updated.
