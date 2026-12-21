# Billing (plans, credits and provider float)

> <!-- doc-status -->
> **Status: LIVE.** Operator runbook for Razorpay billing, provider float, rollout and rollback.

This runbook covers F30: plans, credit wallets, Razorpay subscriptions and
invoices, the provider float monitor, billing emails and the `/ops/billing`
console. Code lives in `src/server/billing/` and
`src/app/api/ops/billing/*`; the customer page is `/portal/settings/billing`.

## 1. How the float works

Customers buy credits (1 credit = $0.01 of retail) and plans (brands + monthly
credits). Behind the wallet, each paying account reserves a worst-case
**provider budget** so Perceev never sells more provider usage than its prepaid
DataForSEO and OpenRouter balances can cover.

- Per-brand monthly scan budget = `30 questions × 4.33 weeks × (4 × $0.0012 + P) × 1.25`
  where `P = BILLING_PERPLEXITY_ANSWER_USD` (default $0.0055) → **$1.6724**.
- Credit budget = `credits × $0.0025` (credits cost cap).
- **Solo** plan (1 brand, 1,000 credits) = `$1.6724 + $2.50` = **$4.1724**
  (about **$4.17** a month).
- Top-up credits still live (`topupRemaining`) are added to the budget while
  they can be spent.

`GET /api/ops/billing` and the 10-minute `billing.balances` job read both
balances (`DataForSEO user_data.money.balance`, OpenRouter
`total_credits − total_usage`) and compare each pool with the sum over paying
accounts (`active`, `past_due`, `comped`) of
`max(0, account budget − spend this period)`. That sum is **committed**;
**headroom** = `balance − committed`.

**Worked example.** Suppose the DataForSEO balance is **$500**, the OpenRouter
balance is **$500**, and five Solo tenants are paying with no spend yet. A Solo
plan's $4.1725 budget splits across the two pools: DataForSEO carries the cheap
engines plus the $2.50 credit budget = **$3.2794** per plan, and OpenRouter
carries Perplexity = **$0.8931** per plan. Committed across five tenants is:

- DataForSEO ≈ `5 × $3.2794` = **$16.40** (the console shows $16.40)
- OpenRouter ≈ `5 × $0.8931` = **$4.47**
- Total committed ≈ **$20.86**

With **$500 in each pool**, headroom is `$500 − $16.40 = $483.60` in
DataForSEO and `$500 − $4.47 = $495.53` in OpenRouter. The binding pool is
DataForSEO at **≈ $483.60**, so the console fits
`floor($483.60 / $4.1725)` = **115** more Solo plans. The console's
"Fits N more Solo plans" uses the smaller headroom of the two pools and shows
**0** when either provider balance is unknown (`ok: false`) — for example if
OpenRouter's balance is unknown, "Fits" shows 0 until it is known.

When a pool's headroom is negative (`status: "short"`), the balance job
auto-pauses new purchases (`purchases_paused = true`, `auto_paused = true`,
`paused_reason` set) unless `BILLING_PAUSE_ON_SHORTFALL=off`. It auto-unpauses
only when the pause was automatic and every pool reports `ok` (never while a
pool is `unknown`). When any pool's headroom is below
`BILLING_FLOAT_MIN_HEADROOM_USD` (default **$25**), an alert email goes to
`BILLING_ALERT_USER_ID` at most once per pool per 6-hour bucket.

## 2. One-time owner setup

### 2.1 Migrations

Apply migrations **185–189** (`185_f30_billing_core`, `186_f30_credits`,
`187_f30_lifecycle`, `188_f30_float_and_email`, and `189` if present) using the
normal production migration process (`docs/PROD_MIGRATIONS.md`,
`docs/runbooks/cloudflare.md`). Do not enable `FEATURE_BILLING` before they
are applied.

### 2.2 Razorpay secrets

Set these three Worker secrets with `wrangler secret put` (add `--env dev` only
if you are testing on the dev Worker; the dev Worker should normally keep no
Razorpay credentials):

```sh
wrangler secret put RAZORPAY_KEY_ID        # rzp_test_... first, rzp_live_... for production
wrangler secret put RAZORPAY_KEY_SECRET
wrangler secret put RAZORPAY_WEBHOOK_SECRET
```

Billing stays refused with `503 billing_not_configured` until **all three** are
set. The key prefix decides the mode shown on `/ops/billing` (`rzp_live_` =
live, anything else = test); never paste key values into logs, tickets or docs.

### 2.3 Razorpay dashboard

1. **Webhook:** add `https://perceev.xyz/api/billing/razorpay/webhook` (use the
   dev host only when testing on dev) with the same secret as
   `RAZORPAY_WEBHOOK_SECRET`. Subscribe to:
   - `subscription.authenticated`, `subscription.activated`,
     `subscription.charged`, `subscription.pending`, `subscription.halted`,
     `subscription.cancelled`, `subscription.completed`,
     `subscription.expired`, `subscription.paused`, `subscription.resumed`,
     `subscription.updated`
   - `order.paid`
   - `payment.captured`, `payment.failed`
   - `payment_link.paid`
   - `refund.processed`
   
   The route verifies the raw-body HMAC signature itself. `lastWebhookAt` on
   `/ops/billing` shows the newest `billing_webhook_events.received_at`; check
   it after the first test webhook.
2. **GST:** configure your GSTIN and place of business under Razorpay → Account
   & Settings → GST so Razorpay issues compliant invoices. Perceev prices INR
   plans and top-ups inclusive of 18% GST (`BILLING_INR_UNIT_PAISE`, default
   `88000` paise per $10 unit plus GST) and records the tax split; it does not
   generate GST invoice PDFs — Razorpay does.
3. **International payments (USD):** enable International Payments in the
   Razorpay dashboard before offering USD plans. USD subscriptions need an
   international card; leave USD out of the rollout until this is on. INR works
   without it. UPI/e-mandate subscriptions cannot be updated in place; Perceev's
   replacement-subscription flow handles that automatically.

### 2.4 Environment variables

All names are listed in `.env.example`; set values as Worker secrets/vars:

| Name | Default / meaning |
| --- | --- |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Required for checkout and webhooks (`503 billing_not_configured` otherwise) |
| `BILLING_INR_UNIT_PAISE` | Default `88000` (₹880 excl. GST per $10 unit) |
| `BILLING_PERPLEXITY_ANSWER_USD` | Default `0.0055` (used in the provider budget) |
| `BILLING_TRIAL_CAP_USD` | Default `2` (monthly spend cap for trial workspaces) |
| `BILLING_FLOAT_MIN_HEADROOM_USD` | Default `25` (low-headroom alert threshold) |
| `BILLING_PAUSE_ON_SHORTFALL` | Default on; set `off` to disable auto-pause |
| `BILLING_ALERT_USER_ID` | Supabase Auth user id of the operator account for float alerts (needs a confirmed email); alerts skipped when unset |
| `LOOPS_TX_BILLING_PAYMENT_FAILED_ID`, `LOOPS_TX_BILLING_CREDITS_LOW_ID`, `LOOPS_TX_BILLING_RENEWAL_DUE_ID`, `LOOPS_TX_BILLING_FLOAT_LOW_ID` | Loops transactional template ids for the four billing emails |
| `FEATURE_BILLING`, `FEATURE_BILLING_BRANDS` | `off` (default), `allowlist` + `FEATURE_BILLING_BRANDS=brand1,brand2`, or `on` |

Billing emails use category `billing` (always sent; transactional). Create the
four Loops templates with the variables in `src/server/email/templates.ts` and
paste their ids into the four `LOOPS_TX_BILLING_*_ID` variables.

## 3. Rollout

1. Apply migrations 185–189 and confirm `/api/health` is healthy.
2. Set Razorpay **test** keys and the webhook secret; add the test webhook.
3. Deploy. Open `/ops/billing` with the operator token and confirm the
   connection card shows **Configured**, **Test** mode, webhook configured and
   `lastWebhookAt` updating after a test event.
4. Mark pilot workspaces **exempt** from `/ops/billing` → Accounts →
   *Comp/Exempt* (or via `PUT /api/ops/billing/accounts/[id]/comp` with
   `{ "status": "exempt", ... }`). Exempt accounts are not billing-managed and
   their existing USD spend caps are left untouched.
5. Turn on `FEATURE_BILLING=allowlist` with `FEATURE_BILLING_BRANDS` naming one
   test workspace. Run a checkout with Razorpay test mode, confirm the plan card
   on `/portal/settings/billing`, check `/ops/billing` shows the account and its
   credits, and confirm the webhook arrived.
6. Switch `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET`
   to live credentials, replace the webhook with the live secret, then set
   `FEATURE_BILLING=on` for everyone.
7. The billing periodics (`billing.credits` every 60 s, `billing.balances`
   every 600 s, `billing.renewals` every 900 s, `billing.reconcile` every
   3600 s) are registered through the job tick once F30 ships; no separate cron
   is needed. Confirm `/api/ops/jobs` shows them running.

## 4. Day-to-day on `/ops/billing`

- **Razorpay connection** — configured/test/live mode, webhook status, last
  webhook, provisioned plan keys. No secrets are shown.
- **Purchases** — pause or unpause new purchases with a reason. An operator
  change clears the automatic-pause marker, so a manual pause is not undone by
  the float monitor.
- **Provider float** — per-pool balance, committed spend, headroom, status and
  fetch time; *Refresh balances* runs `POST /api/ops/billing/balances/refresh`
  immediately. Top up DataForSEO/OpenRouter when a pool is low or short.
- **Accounts** — per-account owner, status, plan, price, period end, credits,
  budget, spend and remaining:
  - *Grant credits* — `/credits` with a non-zero `delta` and a note of at least
    5 characters; recorded in the ledger.
  - *Comp/Exempt* — `/comp` sets `comped` (entitlements without payment,
    monthly grants), `exempt` (pilots, not billing-managed) or `trial`, then
    re-syncs spend caps.
  - *Resync* — `/resync` fetches the account's latest Razorpay subscription and
    applies its status (same mapping as the hourly reconcile job).

`billing.renewals` creates invoice-mode renewal orders and Razorpay payment
links inside the 7-day notice window (idempotency key
`renewal:<account>:<period_end>`), halts invoice-mode accounts unpaid 3 days
after period end, cancels accounts marked cancel-at-period-end, sweeps low
credit balances, and re-syncs caps for changed accounts. Links are emailed by
`billing_renewal_due`; if the provider is unreachable the next window retries
the same order row.

## 5. Rollback

- Set `FEATURE_BILLING=off` (or remove the brand from `FEATURE_BILLING_BRANDS`).
  Billing-managed workspaces immediately return to the existing USD behaviour;
  all billing tables and history are kept.
- To stop new purchases without disabling entitlements, pause purchases on
  `/ops/billing` (or set `BILLING_PAUSE_ON_SHORTFALL=off` to stop auto-pause).
- To fully stop billing, also cancel live Razorpay subscriptions in the
  Razorpay dashboard; webhooks continue to be accepted while the route is
  deployed.
- Caps written by billing (`workspace_spend_limits.updated_by = 'billing'`)
  remain in the table after turning the flag off; restore a pilot's previous
  caps with `PUT /api/ops/spend/limits/[brandKey]` if needed. Exempt accounts
  were never touched.

## 6. Troubleshooting

- `503 billing_not_configured` — one of the three Razorpay secrets is missing;
  set all three and redeploy/reload.
- `503 purchases_paused` — operator pause (clear on `/ops/billing`) or float
  auto-pause: check the shortfall and top up the provider, then *Refresh
  balances*.
- No float alert email — `BILLING_ALERT_USER_ID` unset or the user has no
  confirmed email, or an alert for that pool already went out in the current
  6-hour bucket.
- `lastWebhookAt` is null — webhook URL/secret mismatch or no events delivered
  yet; Razorpay dashboard webhook logs show delivery attempts.
