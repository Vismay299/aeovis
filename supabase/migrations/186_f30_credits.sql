-- F30: credit wallet buckets, holds, ledger and included-scan allowances.
-- Service-role only: RLS is enabled with no policies and anon/authenticated
-- have no table, sequence or function access. Idempotent DDL: safe to re-run.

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
CREATE INDEX IF NOT EXISTS credit_buckets_live_idx
  ON public.credit_buckets (account_id, expires_at) WHERE remaining > 0;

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
  allocations jsonb NOT NULL DEFAULT '[]'::jsonb,
  debited_credits integer CHECK (debited_credits IS NULL OR debited_credits >= 0),
  reason text CHECK (reason IS NULL OR length(reason) <= 200),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT credit_holds_idem UNIQUE (account_id, idempotency_key),
  CONSTRAINT credit_holds_closed CHECK ((status = 'held') = (closed_at IS NULL))
);
COMMENT ON COLUMN public.credit_holds.allocations IS 'Bucket allocations consumed by this hold: [{bucket_id, credits}].';
CREATE INDEX IF NOT EXISTS credit_holds_open_idx ON public.credit_holds (created_at) WHERE status = 'held';
CREATE INDEX IF NOT EXISTS credit_holds_subject_idx ON public.credit_holds (subject_kind, subject_id) WHERE subject_kind IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.credit_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  brand_key text,
  kind text NOT NULL CHECK (kind IN ('grant','hold','debit','release','expire','adjust')),
  credits integer NOT NULL CHECK (credits >= 0),
  available_delta integer NOT NULL,
  bucket_id uuid,
  hold_id uuid,
  action text,
  ref text,
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN public.credit_ledger.credits IS
  'Magnitude of the movement. Usage is the sum of credits of debit rows.';
COMMENT ON COLUMN public.credit_ledger.available_delta IS
  'Signed change of the available balance: hold -n, release +n, debit 0, grant +n, expire -n, adjust +/-n.';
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

CREATE OR REPLACE FUNCTION public.billing_grant_credits(
  p_account uuid, p_source text, p_credits integer, p_ref text,
  p_expires_at timestamptz, p_period_start timestamptz DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_id uuid; v_created boolean := false;
BEGIN
  IF p_credits IS NULL OR p_credits <= 0 THEN RAISE EXCEPTION 'credits must be positive'; END IF;
  IF p_ref IS NULL OR length(p_ref) < 1 OR length(p_ref) > 200 THEN RAISE EXCEPTION 'invalid ref'; END IF;
  INSERT INTO public.credit_buckets(account_id, source, granted, remaining, ref, period_start, expires_at)
  VALUES (p_account, p_source, p_credits, p_credits, p_ref, p_period_start, p_expires_at)
  ON CONFLICT (account_id, source, ref) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    v_created := true;
    INSERT INTO public.credit_ledger(account_id, kind, credits, available_delta, bucket_id, ref, note)
    VALUES (p_account, 'grant', p_credits, p_credits, v_id, p_ref, p_note);
  ELSE
    SELECT id INTO v_id FROM public.credit_buckets
     WHERE account_id = p_account AND source = p_source AND ref = p_ref;
  END IF;
  RETURN jsonb_build_object('bucket_id', v_id, 'created', v_created);
END $$;

CREATE OR REPLACE FUNCTION public.billing_adjust_credits(
  p_account uuid, p_delta integer, p_note text, p_ref text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE a billing_accounts; b credit_buckets; v_available integer; v_bucket uuid;
  v_remaining integer; v_removed integer := 0; v_take integer;
BEGIN
  IF p_note IS NULL OR length(btrim(p_note)) < 5 THEN
    RAISE EXCEPTION 'note must be at least 5 characters';
  END IF;
  IF p_delta IS NULL OR p_delta = 0 THEN RAISE EXCEPTION 'delta must be non-zero'; END IF;
  IF p_ref IS NULL OR length(p_ref) < 1 OR length(p_ref) > 200 THEN RAISE EXCEPTION 'invalid ref'; END IF;
  SELECT * INTO a FROM public.billing_accounts WHERE id = p_account FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account not found'; END IF;
  IF p_delta > 0 THEN
    INSERT INTO public.credit_buckets(account_id, source, granted, remaining, ref, expires_at)
    VALUES (p_account, 'adjustment', p_delta, p_delta, p_ref, now() + interval '12 months')
    ON CONFLICT (account_id, source, ref) DO NOTHING
    RETURNING id INTO v_bucket;
    IF v_bucket IS NOT NULL THEN
      INSERT INTO public.credit_ledger(account_id, kind, credits, available_delta, bucket_id, ref, note)
      VALUES (p_account, 'adjust', p_delta, p_delta, v_bucket, p_ref, p_note);
    END IF;
  ELSE
    v_remaining := -p_delta;
    FOR b IN
      SELECT * FROM public.credit_buckets
       WHERE account_id = p_account AND remaining > 0 AND expires_at > now()
       ORDER BY (source = 'topup'), expires_at, created_at, id
       FOR UPDATE
    LOOP
      EXIT WHEN v_remaining <= 0;
      v_take := least(b.remaining, v_remaining);
      UPDATE public.credit_buckets SET remaining = remaining - v_take WHERE id = b.id;
      v_remaining := v_remaining - v_take;
      v_removed := v_removed + v_take;
    END LOOP;
    INSERT INTO public.credit_ledger(account_id, kind, credits, available_delta, ref, note)
    VALUES (p_account, 'adjust', v_removed, -v_removed, p_ref, p_note);
  END IF;
  SELECT coalesce(sum(remaining), 0)::integer INTO v_available
    FROM public.credit_buckets WHERE account_id = p_account AND expires_at > now();
  RETURN jsonb_build_object('available', v_available);
END $$;

CREATE OR REPLACE FUNCTION public.billing_hold_credits(
  p_account uuid, p_brand text, p_action text, p_credits integer, p_idempotency text,
  p_subject_kind text DEFAULT NULL, p_subject_id text DEFAULT NULL, p_orphan_seconds integer DEFAULT 1800)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE a billing_accounts; h credit_holds; b credit_buckets;
  v_available integer; v_remaining integer; v_take integer; v_hold_id uuid;
  v_alloc jsonb := '[]'::jsonb;
BEGIN
  IF p_credits IS NULL OR p_credits <= 0 THEN RAISE EXCEPTION 'credits must be positive'; END IF;
  IF p_idempotency IS NULL OR length(p_idempotency) < 1 OR length(p_idempotency) > 300 THEN
    RAISE EXCEPTION 'invalid idempotency key';
  END IF;
  IF p_orphan_seconds IS NULL OR p_orphan_seconds <= 0 THEN RAISE EXCEPTION 'invalid orphan seconds'; END IF;
  SELECT * INTO a FROM public.billing_accounts WHERE id = p_account FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account not found'; END IF;
  SELECT * INTO h FROM public.credit_holds
   WHERE account_id = p_account AND idempotency_key = p_idempotency;
  IF FOUND THEN
    SELECT coalesce(sum(remaining), 0)::integer INTO v_available
      FROM public.credit_buckets WHERE account_id = p_account AND expires_at > now();
    IF h.credits <> p_credits THEN
      RETURN jsonb_build_object('granted', false, 'existing', true, 'hold_id', h.id,
                                'reason', 'idempotency_mismatch', 'available', v_available);
    END IF;
    RETURN jsonb_build_object('granted', h.status = 'held', 'hold_id', h.id,
                              'existing', true, 'available', v_available);
  END IF;
  SELECT coalesce(sum(remaining), 0)::integer INTO v_available
    FROM public.credit_buckets WHERE account_id = p_account AND expires_at > now();
  IF v_available < p_credits THEN
    RETURN jsonb_build_object('granted', false, 'hold_id', NULL, 'existing', false,
                              'available', v_available, 'reason', 'insufficient_credits');
  END IF;
  v_remaining := p_credits;
  FOR b IN
    SELECT * FROM public.credit_buckets
     WHERE account_id = p_account AND remaining > 0 AND expires_at > now()
     ORDER BY (source = 'topup'), expires_at, created_at, id
     FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := least(b.remaining, v_remaining);
    UPDATE public.credit_buckets SET remaining = remaining - v_take WHERE id = b.id;
    v_alloc := v_alloc || jsonb_build_array(jsonb_build_object('bucket_id', b.id, 'credits', v_take));
    v_remaining := v_remaining - v_take;
  END LOOP;
  INSERT INTO public.credit_holds(account_id, brand_key, action, credits, status, idempotency_key,
                                  subject_kind, subject_id, allocations, expires_at)
  VALUES (p_account, p_brand, p_action, p_credits, 'held', p_idempotency,
          p_subject_kind, p_subject_id, v_alloc, now() + make_interval(secs => p_orphan_seconds))
  RETURNING id INTO v_hold_id;
  INSERT INTO public.credit_ledger(account_id, brand_key, kind, credits, available_delta, hold_id, action, ref)
  VALUES (p_account, p_brand, 'hold', p_credits, -p_credits, v_hold_id, p_action, p_idempotency);
  RETURN jsonb_build_object('granted', true, 'hold_id', v_hold_id, 'existing', false,
                            'available', v_available - p_credits);
END $$;

CREATE OR REPLACE FUNCTION public.billing_attach_hold(
  p_hold uuid, p_subject_kind text, p_subject_id text)
RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v integer;
BEGIN
  UPDATE public.credit_holds
     SET subject_kind = p_subject_kind, subject_id = p_subject_id
   WHERE id = p_hold AND status = 'held';
  GET DIAGNOSTICS v = ROW_COUNT;
  RETURN v = 1;
END $$;

CREATE OR REPLACE FUNCTION public.billing_settle_hold(
  p_hold uuid, p_credits_used integer, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE h credit_holds; b credit_buckets; rec record;
  v_used integer; v_return integer; v_left integer; v_bucket_id uuid;
  v_give integer; v_alloc_credits integer;
BEGIN
  SELECT * INTO h FROM public.credit_holds WHERE id = p_hold FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'hold not found'; END IF;
  IF h.status <> 'held' THEN
    RETURN jsonb_build_object('status', h.status,
      'debited', coalesce(h.debited_credits, 0),
      'released', h.credits - coalesce(h.debited_credits, 0));
  END IF;
  v_used := greatest(0, least(coalesce(p_credits_used, 0), h.credits));
  v_return := h.credits - v_used;
  IF v_used > 0 THEN
    INSERT INTO public.credit_ledger(account_id, brand_key, kind, credits, available_delta, hold_id, action, ref, note)
    VALUES (h.account_id, h.brand_key, 'debit', v_used, 0, h.id, h.action, h.idempotency_key, p_reason);
  END IF;
  v_left := v_return;
  IF v_left > 0 THEN
    FOR rec IN
      SELECT e.value AS alloc
        FROM jsonb_array_elements(h.allocations) WITH ORDINALITY AS e(value, ord)
       ORDER BY e.ord DESC
    LOOP
      EXIT WHEN v_left <= 0;
      v_bucket_id := (rec.alloc->>'bucket_id')::uuid;
      v_alloc_credits := coalesce((rec.alloc->>'credits')::integer, 0);
      v_give := least(v_left, v_alloc_credits);
      IF v_give > 0 THEN
        SELECT * INTO b FROM public.credit_buckets WHERE id = v_bucket_id FOR UPDATE;
        IF FOUND AND b.expires_at > now() THEN
          UPDATE public.credit_buckets
             SET remaining = least(granted, remaining + v_give)
           WHERE id = v_bucket_id;
          INSERT INTO public.credit_ledger(account_id, brand_key, kind, credits, available_delta, bucket_id, hold_id, action, ref, note)
          VALUES (h.account_id, h.brand_key, 'release', v_give, v_give, v_bucket_id, h.id, h.action, h.idempotency_key, p_reason);
        ELSE
          INSERT INTO public.credit_ledger(account_id, brand_key, kind, credits, available_delta, bucket_id, hold_id, action, ref, note)
          VALUES (h.account_id, h.brand_key, 'release', v_give, v_give, v_bucket_id, h.id, h.action, h.idempotency_key, p_reason);
          INSERT INTO public.credit_ledger(account_id, brand_key, kind, credits, available_delta, bucket_id, hold_id, action, ref, note)
          VALUES (h.account_id, h.brand_key, 'expire', v_give, -v_give, v_bucket_id, h.id, h.action, h.idempotency_key, 'returned_to_expired_bucket');
        END IF;
        v_left := v_left - v_give;
      END IF;
    END LOOP;
  END IF;
  UPDATE public.credit_holds
     SET status = CASE WHEN v_used > 0 THEN 'debited' ELSE 'released' END,
         debited_credits = v_used,
         reason = p_reason,
         closed_at = now()
   WHERE id = h.id;
  RETURN jsonb_build_object('status', CASE WHEN v_used > 0 THEN 'debited' ELSE 'released' END,
                            'debited', v_used, 'released', v_return);
END $$;

CREATE OR REPLACE FUNCTION public.billing_claim_included_scan(
  p_brand text, p_scan_job uuid, p_week_start date, p_trial boolean)
RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_account uuid; a billing_accounts; v_claimed uuid;
BEGIN
  v_account := public.billing_account_for_brand(p_brand);
  IF v_account IS NULL THEN RETURN false; END IF;
  IF coalesce(p_trial, false) THEN
    SELECT * INTO a FROM public.billing_accounts WHERE id = v_account FOR UPDATE;
    IF NOT FOUND OR a.trial_scan_used THEN RETURN false; END IF;
    INSERT INTO public.billing_included_scans(brand_key, week_start, account_id, scan_job_id, kind)
    VALUES (p_brand, p_week_start, v_account, p_scan_job, 'trial')
    ON CONFLICT DO NOTHING
    RETURNING scan_job_id INTO v_claimed;
    IF v_claimed IS NULL THEN RETURN false; END IF;
    UPDATE public.billing_accounts SET trial_scan_used = true WHERE id = v_account;
    RETURN true;
  END IF;
  INSERT INTO public.billing_included_scans(brand_key, week_start, account_id, scan_job_id, kind)
  VALUES (p_brand, p_week_start, v_account, p_scan_job, 'weekly')
  ON CONFLICT DO NOTHING
  RETURNING scan_job_id INTO v_claimed;
  RETURN v_claimed IS NOT NULL;
END $$;

-- Gives an included allowance back when the scan it was claimed for never
-- started (scan row creation or window start failed). A trial claim also
-- resets trial_scan_used, matching the sweeper's un-claim.
CREATE OR REPLACE FUNCTION public.billing_unclaim_included_scan(p_scan_job uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r record;
BEGIN
  DELETE FROM public.billing_included_scans
   WHERE scan_job_id = p_scan_job
  RETURNING account_id, kind INTO r;
  IF NOT FOUND THEN RETURN false; END IF;
  IF r.kind = 'trial' THEN
    UPDATE public.billing_accounts SET trial_scan_used = false WHERE id = r.account_id;
  END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.billing_settle_subject_holds(p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE h credit_holds; r record; v_status text; v_job_id uuid; v_used integer;
  v_terminal boolean; v_total integer; v_delivered integer;
  v_debited integer := 0; v_released integer := 0; v_unclaimed integer := 0;
  v_result jsonb; v_limit integer;
BEGIN
  v_limit := greatest(1, coalesce(p_limit, 200));
  FOR h IN
    SELECT ch.* FROM public.credit_holds ch
     WHERE ch.status = 'held'
       AND (
         (ch.subject_kind IS NULL AND ch.expires_at <= now())
         OR (ch.subject_kind = 'job' AND EXISTS (
               SELECT 1 FROM public.jobs j
                WHERE j.id::text = ch.subject_id
                  AND j.status IN ('completed','partial','failed','cancelled')))
         OR (ch.subject_kind = 'scan_job' AND EXISTS (
               SELECT 1 FROM public.scan_jobs sj
                WHERE sj.id::text = ch.subject_id
                  AND sj.status IN ('complete','failed','cancelled')))
         OR (ch.subject_kind = 'explore_run' AND EXISTS (
               SELECT 1 FROM public.explore_runs er
                WHERE er.id::text = ch.subject_id
                  AND er.status IN ('completed','partial','failed','cancelled')))
         OR (ch.subject_kind = 'site_audit' AND EXISTS (
               SELECT 1 FROM public.site_audits sa
                WHERE sa.id::text = ch.subject_id
                  AND sa.status IN ('completed','partial','failed','cancelled')))
         OR (ch.subject_kind = 'rank_check_run' AND EXISTS (
               SELECT 1 FROM public.rank_check_runs rc
                WHERE rc.id::text = ch.subject_id
                  AND rc.status IN ('completed','failed')))
         OR (ch.subject_kind = 'content_job' AND EXISTS (
               SELECT 1 FROM public.content_jobs cj
                WHERE cj.id::text = ch.subject_id
                  AND cj.status IN ('awaiting_approval','approved','published','completed','partial','failed','rejected','cancelled')))
       )
     ORDER BY ch.created_at, ch.id
     LIMIT v_limit
     FOR UPDATE
  LOOP
    IF h.subject_kind IS NULL THEN
      IF h.expires_at <= now() THEN
        v_result := public.billing_settle_hold(h.id, 0, 'orphaned');
        IF v_result->>'status' = 'debited' THEN v_debited := v_debited + 1;
        ELSE v_released := v_released + 1; END IF;
      END IF;
      CONTINUE;
    END IF;
    v_terminal := false;
    v_used := 0;
    v_status := NULL;
    IF h.subject_kind = 'job' THEN
      SELECT status INTO v_status FROM public.jobs WHERE id::text = h.subject_id;
      IF FOUND THEN
        IF v_status IN ('completed','partial') THEN v_used := h.credits; v_terminal := true;
        ELSIF v_status IN ('failed','cancelled') THEN v_used := 0; v_terminal := true; END IF;
      END IF;
    ELSIF h.subject_kind = 'scan_job' THEN
      SELECT id, status INTO v_job_id, v_status FROM public.scan_jobs WHERE id::text = h.subject_id;
      IF FOUND THEN
        IF v_status = 'complete' THEN v_used := h.credits; v_terminal := true;
        ELSIF v_status IN ('failed','cancelled') THEN
          SELECT count(*)::integer,
                 count(*) FILTER (WHERE state IN ('answered','valid_no_aio'))::integer
            INTO v_total, v_delivered
            FROM public.probe_observations WHERE job_id = v_job_id;
          IF v_total = 0 THEN v_used := 0;
          ELSE v_used := (h.credits::bigint * v_delivered / v_total)::integer; END IF;
          v_terminal := true;
        END IF;
      END IF;
    ELSIF h.subject_kind = 'explore_run' THEN
      SELECT status INTO v_status FROM public.explore_runs WHERE id::text = h.subject_id;
      IF FOUND THEN
        IF v_status IN ('completed','partial') THEN v_used := h.credits; v_terminal := true;
        ELSIF v_status IN ('failed','cancelled') THEN v_used := 0; v_terminal := true; END IF;
      END IF;
    ELSIF h.subject_kind = 'site_audit' THEN
      SELECT status INTO v_status FROM public.site_audits WHERE id::text = h.subject_id;
      IF FOUND THEN
        IF v_status IN ('completed','partial') THEN v_used := h.credits; v_terminal := true;
        ELSIF v_status IN ('failed','cancelled') THEN v_used := 0; v_terminal := true; END IF;
      END IF;
    ELSIF h.subject_kind = 'rank_check_run' THEN
      SELECT status INTO v_status FROM public.rank_check_runs WHERE id::text = h.subject_id;
      IF FOUND THEN
        IF v_status = 'completed' THEN v_used := h.credits; v_terminal := true;
        ELSIF v_status = 'failed' THEN v_used := 0; v_terminal := true; END IF;
      END IF;
    ELSIF h.subject_kind = 'content_job' THEN
      SELECT status INTO v_status FROM public.content_jobs WHERE id::text = h.subject_id;
      IF FOUND THEN
        IF v_status IN ('awaiting_approval','approved','published','completed','partial') THEN
          v_used := h.credits; v_terminal := true;
        ELSIF v_status IN ('failed','rejected','cancelled') THEN
          v_used := 0; v_terminal := true;
        END IF;
      END IF;
    END IF;
    IF v_terminal THEN
      v_result := public.billing_settle_hold(h.id, v_used,
        CASE WHEN v_used = 0 THEN coalesce(v_status, 'released') ELSE NULL END);
      IF v_result->>'status' = 'debited' THEN v_debited := v_debited + 1;
      ELSE v_released := v_released + 1; END IF;
    END IF;
  END LOOP;
  FOR r IN
    WITH deleted AS (
      DELETE FROM public.billing_included_scans b
       USING public.scan_jobs s
       WHERE b.scan_job_id = s.id
         AND s.status IN ('failed','cancelled')
         AND NOT EXISTS (
           SELECT 1 FROM public.probe_observations o
            WHERE o.job_id = s.id AND o.state IN ('answered','valid_no_aio'))
      RETURNING b.account_id, b.kind
    )
    SELECT account_id, kind FROM deleted
  LOOP
    v_unclaimed := v_unclaimed + 1;
    IF r.kind = 'trial' THEN
      UPDATE public.billing_accounts SET trial_scan_used = false WHERE id = r.account_id;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('debited', v_debited, 'released', v_released, 'unclaimed', v_unclaimed);
END $$;

CREATE OR REPLACE FUNCTION public.billing_expire_credits(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SET search_path = public AS $$
DECLARE b credit_buckets; v integer := 0;
BEGIN
  FOR b IN
    SELECT * FROM public.credit_buckets
     WHERE remaining > 0 AND expires_at <= p_now
     ORDER BY expires_at, id
     FOR UPDATE
  LOOP
    UPDATE public.credit_buckets SET remaining = 0 WHERE id = b.id;
    INSERT INTO public.credit_ledger(account_id, kind, credits, available_delta, bucket_id, ref, note)
    VALUES (b.account_id, 'expire', b.remaining, -b.remaining, b.id, b.ref, 'expired');
    v := v + 1;
  END LOOP;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.billing_account_balance(p_account uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_available integer; v_held integer; v_plan integer; v_topup integer; v_next timestamptz;
BEGIN
  SELECT coalesce(sum(remaining), 0)::integer INTO v_available
    FROM public.credit_buckets WHERE account_id = p_account AND expires_at > now();
  SELECT coalesce(sum(credits), 0)::integer INTO v_held
    FROM public.credit_holds WHERE account_id = p_account AND status = 'held';
  SELECT coalesce(sum(remaining), 0)::integer INTO v_plan
    FROM public.credit_buckets WHERE account_id = p_account AND source = 'plan' AND expires_at > now();
  SELECT coalesce(sum(remaining), 0)::integer INTO v_topup
    FROM public.credit_buckets WHERE account_id = p_account AND source = 'topup' AND expires_at > now();
  SELECT min(expires_at) INTO v_next
    FROM public.credit_buckets
   WHERE account_id = p_account AND remaining > 0 AND expires_at > now();
  RETURN jsonb_build_object('available', v_available, 'held', v_held,
    'plan_remaining', v_plan, 'topup_remaining', v_topup, 'next_expiry', v_next);
END $$;

ALTER TABLE public.credit_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_included_scans ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.credit_buckets, public.credit_holds, public.credit_ledger,
  public.billing_included_scans FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.credit_buckets, public.credit_holds, public.credit_ledger,
  public.billing_included_scans TO service_role;
REVOKE ALL ON SEQUENCE public.credit_ledger_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.credit_ledger_id_seq TO service_role;

REVOKE ALL ON FUNCTION public.billing_grant_credits(uuid, text, integer, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_adjust_credits(uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_hold_credits(uuid, text, text, integer, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_attach_hold(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_settle_hold(uuid, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_claim_included_scan(text, uuid, date, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_unclaim_included_scan(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_settle_subject_holds(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_expire_credits(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_account_balance(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.billing_grant_credits(uuid, text, integer, text, timestamptz, timestamptz, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_adjust_credits(uuid, integer, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_hold_credits(uuid, text, text, integer, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_attach_hold(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_settle_hold(uuid, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_claim_included_scan(text, uuid, date, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_unclaim_included_scan(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_settle_subject_holds(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_expire_credits(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_account_balance(uuid) TO service_role;
