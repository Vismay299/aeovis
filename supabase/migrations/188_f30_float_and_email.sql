-- F30: provider balance snapshots and alert state, plus the four billing email
-- templates in the F25 outbox. Service-role only for the new tables.
-- Idempotent DDL: safe to re-run.

CREATE TABLE IF NOT EXISTS public.provider_balance_snapshots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('dataforseo','openrouter')),
  ok boolean NOT NULL,
  balance_usd numeric(12,6),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_balance_snapshots_latest_idx
  ON public.provider_balance_snapshots (provider, fetched_at DESC);

CREATE TABLE IF NOT EXISTS public.billing_alerts (
  alert_key text PRIMARY KEY CHECK (length(alert_key) <= 100),
  state text NOT NULL CHECK (length(state) <= 50),
  last_sent_at timestamptz
);

ALTER TABLE public.provider_balance_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.provider_balance_snapshots, public.billing_alerts
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.provider_balance_snapshots, public.billing_alerts TO service_role;
REVOKE ALL ON SEQUENCE public.provider_balance_snapshots_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.provider_balance_snapshots_id_seq TO service_role;

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.email_outbox'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%scan_finished%'
       AND pg_get_constraintdef(oid) LIKE '%contact_milestones%'
  LOOP
    EXECUTE format('ALTER TABLE public.email_outbox DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_template_check CHECK (template IN ('scan_finished','schedule_skipped','spend_cap_reached','signed_up','contact_signup','contact_milestones','billing_payment_failed','billing_credits_low','billing_renewal_due','billing_float_low'));
