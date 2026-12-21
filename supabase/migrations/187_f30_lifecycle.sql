-- F30: workspace attachment, slot management, subscription charges, order
-- fulfilment, monthly grants and per-account spend. Service-role only.
-- Idempotent DDL: safe to re-run.

CREATE OR REPLACE FUNCTION public.billing_set_slot_states(p_account uuid)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_brands integer; v_active integer; v_free integer;
BEGIN
  SELECT a.brands INTO v_brands
    FROM public.billing_accounts a WHERE a.id = p_account FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public.billing_account_workspaces w
   WHERE w.account_id = p_account FOR UPDATE;
  WITH ranked AS (
    SELECT w.brand_key,
           row_number() OVER (ORDER BY w.attached_at ASC, w.brand_key ASC) AS rn
      FROM public.billing_account_workspaces w
     WHERE w.account_id = p_account AND w.slot_state = 'active'
  )
  UPDATE public.billing_account_workspaces w
     SET slot_state = 'over_limit'
    FROM ranked r
   WHERE w.brand_key = r.brand_key AND r.rn > v_brands;
  SELECT count(*)::integer INTO v_active
    FROM public.billing_account_workspaces w
   WHERE w.account_id = p_account AND w.slot_state = 'active';
  v_free := greatest(0, v_brands - v_active);
  IF v_free > 0 THEN
    WITH ranked AS (
      SELECT w.brand_key,
             row_number() OVER (ORDER BY w.attached_at ASC, w.brand_key ASC) AS rn
        FROM public.billing_account_workspaces w
       WHERE w.account_id = p_account AND w.slot_state = 'over_limit'
    )
    UPDATE public.billing_account_workspaces w
       SET slot_state = 'active'
      FROM ranked r
     WHERE w.brand_key = r.brand_key AND r.rn <= v_free;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.billing_attach_workspace(p_brand text, p_owner uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_account uuid;
BEGIN
  INSERT INTO public.billing_accounts(owner_user_id) VALUES (p_owner)
  ON CONFLICT (owner_user_id) DO NOTHING;
  SELECT a.id INTO v_account
    FROM public.billing_accounts a WHERE a.owner_user_id = p_owner;
  INSERT INTO public.billing_account_workspaces(brand_key, account_id)
  VALUES (p_brand, v_account)
  ON CONFLICT (brand_key) DO NOTHING;
  PERFORM public.billing_set_slot_states(v_account);
  RETURN v_account;
END $$;

CREATE OR REPLACE FUNCTION public.billing_on_owner_membership()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  -- Attach to the brand's EARLIEST owner, not NEW.user_id: adding a co-owner
  -- to a workspace that predates billing must not make the co-owner the
  -- billing account owner (review F30-R2-F1).
  IF NOT EXISTS (
    SELECT 1 FROM public.billing_account_workspaces w WHERE w.brand_key = NEW.brand_key
  ) THEN
    PERFORM public.billing_account_for_brand(NEW.brand_key);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS billing_on_owner_membership ON public.customer_brand_memberships;
CREATE TRIGGER billing_on_owner_membership
  AFTER INSERT ON public.customer_brand_memberships
  FOR EACH ROW WHEN (NEW.role = 'owner')
  EXECUTE FUNCTION public.billing_on_owner_membership();

CREATE OR REPLACE FUNCTION public.billing_account_for_brand(p_brand text)
RETURNS uuid LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_account uuid; v_owner uuid; v_orphan boolean;
BEGIN
  SELECT w.account_id, (a.owner_user_id IS NULL AND a.status IN ('trial', 'cancelled'))
    INTO v_account, v_orphan
    FROM public.billing_account_workspaces w
    JOIN public.billing_accounts a ON a.id = w.account_id
   WHERE w.brand_key = p_brand;
  IF FOUND AND NOT v_orphan THEN RETURN v_account; END IF;
  -- The account's owner was deleted and nothing is paid for: re-home the
  -- workspace with its current earliest owner. Ownerless paid accounts stay
  -- put for the operator.
  IF FOUND THEN
    DELETE FROM public.billing_account_workspaces WHERE brand_key = p_brand;
  END IF;
  SELECT m.user_id INTO v_owner
    FROM public.customer_brand_memberships m
   WHERE m.brand_key = p_brand AND m.role = 'owner'
   ORDER BY m.created_at ASC, m.user_id ASC
   LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN public.billing_attach_workspace(p_brand, v_owner);
END $$;

CREATE OR REPLACE FUNCTION public.billing_choose_active_brands(p_account uuid, p_brands text[])
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_brands integer; v_keys text[];
BEGIN
  SELECT a.brands INTO v_brands
    FROM public.billing_accounts a WHERE a.id = p_account FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account not found'; END IF;
  SELECT coalesce(array_agg(DISTINCT t.k), ARRAY[]::text[]) INTO v_keys
    FROM unnest(coalesce(p_brands, ARRAY[]::text[])) AS t(k);
  IF cardinality(v_keys) > v_brands THEN RAISE EXCEPTION 'too_many_brands'; END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(v_keys) AS t(k)
     WHERE NOT EXISTS (
       SELECT 1 FROM public.billing_account_workspaces w
        WHERE w.account_id = p_account AND w.brand_key = t.k)
  ) THEN RAISE EXCEPTION 'brand_not_in_account'; END IF;
  UPDATE public.billing_account_workspaces w
     SET slot_state = CASE WHEN w.brand_key = ANY(v_keys) THEN 'active' ELSE 'over_limit' END
   WHERE w.account_id = p_account;
END $$;

CREATE OR REPLACE FUNCTION public.billing_apply_subscription_charge(
  p_provider_subscription_id text, p_payment_id text, p_amount_minor bigint,
  p_tax_minor bigint, p_currency text, p_method text,
  p_period_start timestamptz, p_period_end timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE s billing_subscriptions; a billing_accounts; b credit_buckets;
  v_account uuid; v_brands integer; v_credits integer; v_granted integer := 0;
  v_grant jsonb; v_reauth text; v_pending_applied boolean := false;
BEGIN
  SELECT * INTO s FROM public.billing_subscriptions
   WHERE provider_subscription_id = p_provider_subscription_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'subscription not found'; END IF;
  v_account := s.account_id;
  SELECT * INTO a FROM public.billing_accounts WHERE id = v_account FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account not found'; END IF;
  IF EXISTS (SELECT 1 FROM public.billing_payments WHERE provider_payment_id = p_payment_id) THEN
    RETURN jsonb_build_object('duplicate', true, 'account_id', v_account, 'granted', 0);
  END IF;
  INSERT INTO public.billing_payments(account_id, provider_payment_id, order_id, subscription_id,
    kind, amount_minor, tax_minor, currency, status, method, period_start, period_end)
  VALUES (v_account, p_payment_id, NULL, s.id, 'subscription_charge',
    p_amount_minor, coalesce(p_tax_minor, 0), p_currency, 'captured', p_method,
    p_period_start, p_period_end);
  IF p_period_end IS NULL
     OR p_period_end <= coalesce(a.current_period_end, '-infinity'::timestamptz) THEN
    RETURN jsonb_build_object('duplicate', false, 'stale', true,
                              'account_id', v_account, 'granted', 0);
  END IF;
  IF a.pending_effective_at IS NOT NULL AND a.pending_effective_at <= p_period_start THEN
    v_brands := coalesce(a.pending_brands, a.brands);
    v_credits := coalesce(a.pending_credits, a.credits_per_month);
    v_pending_applied := true;
    UPDATE public.billing_accounts
       SET pending_brands = NULL, pending_credits = NULL, pending_effective_at = NULL
     WHERE id = v_account;
  ELSE
    v_brands := s.brands;
    v_credits := s.credits;
  END IF;
  v_reauth := CASE WHEN a.reauth_subscription_id = p_provider_subscription_id
                   THEN NULL ELSE a.reauth_subscription_id END;
  UPDATE public.billing_accounts
     SET status = 'active',
         billing_mode = 'subscription',
         billing_interval = 'month',
         currency = p_currency,
         price_minor = p_amount_minor,
         tax_minor = coalesce(p_tax_minor, 0),
         brands = v_brands,
         credits_per_month = v_credits,
         current_period_start = p_period_start,
         current_period_end = p_period_end,
         cancel_at_period_end = coalesce(s.cancel_at_cycle_end, false),
         reauth_subscription_id = v_reauth
   WHERE id = v_account;
  UPDATE public.billing_subscriptions
     SET status = 'active', current_start = p_period_start, current_end = p_period_end,
         brands = CASE WHEN v_pending_applied THEN v_brands ELSE brands END,
         credits = CASE WHEN v_pending_applied THEN v_credits ELSE credits END
   WHERE id = s.id;
  FOR b IN
    SELECT * FROM public.credit_buckets
     WHERE account_id = v_account AND source IN ('plan','upgrade') AND remaining > 0
       AND expires_at <= p_period_end
       AND coalesce(period_start, created_at) < p_period_start
     ORDER BY expires_at, id
     FOR UPDATE
  LOOP
    UPDATE public.credit_buckets SET remaining = 0 WHERE id = b.id;
    INSERT INTO public.credit_ledger(account_id, kind, credits, available_delta, bucket_id, ref, note)
    VALUES (v_account, 'expire', b.remaining, -b.remaining, b.id, b.ref, 'period_rollover');
  END LOOP;
  IF v_credits > 0 AND p_period_end > now() THEN
    v_grant := public.billing_grant_credits(v_account, 'plan', v_credits,
      'sub:' || p_payment_id, p_period_end, p_period_start, NULL);
    v_granted := v_credits;
  END IF;
  PERFORM public.billing_set_slot_states(v_account);
  RETURN jsonb_build_object('duplicate', false, 'account_id', v_account, 'granted', v_granted);
END $$;

-- Shared helper for applying a paid renewal order. Both the immediate renewal
-- path in billing_apply_order_paid and the deferred early-renewal path in
-- billing_apply_due_renewals call this so the period, pending change, bucket
-- rollover, grant and slots are identical. p_start overrides the period start
-- for a deferred early renewal (it continues from the old period end).
CREATE OR REPLACE FUNCTION public.billing_apply_renewal_locked(
  p_order uuid, p_start timestamptz DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE o billing_orders; a billing_accounts; b credit_buckets;
  v_brands integer; v_credits integer; v_interval text; v_currency text;
  v_start timestamptz; v_end timestamptz; v_apply jsonb;
  v_pending_applied boolean := false; v_next timestamptz;
BEGIN
  SELECT * INTO o FROM public.billing_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;
  SELECT * INTO a FROM public.billing_accounts WHERE id = o.account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account not found'; END IF;
  v_apply := o.apply;
  v_brands := coalesce((v_apply->>'brands')::integer, a.brands);
  v_credits := coalesce((v_apply->>'credits')::integer, a.credits_per_month);
  v_interval := coalesce(v_apply->>'interval', a.billing_interval, 'month');
  v_currency := coalesce(v_apply->>'currency', o.currency, a.currency);
  v_start := coalesce(p_start,
    CASE WHEN a.current_period_end IS NOT NULL AND a.current_period_end > now()
         THEN a.current_period_end ELSE now() END);
  IF a.pending_effective_at IS NOT NULL AND a.pending_effective_at <= v_start THEN
    v_brands := coalesce(a.pending_brands, v_brands);
    v_credits := coalesce(a.pending_credits, v_credits);
    v_pending_applied := true;
  END IF;
  v_end := v_start + CASE WHEN v_interval = 'year' THEN interval '1 year' ELSE interval '1 month' END;
  v_next := CASE WHEN v_interval = 'year' THEN v_start + interval '1 month' ELSE NULL END;
  UPDATE public.billing_accounts
     SET status = 'active', billing_mode = 'invoice', billing_interval = v_interval,
         currency = v_currency, brands = v_brands, credits_per_month = v_credits,
         price_minor = o.amount_minor, tax_minor = o.tax_minor,
         current_period_start = v_start, current_period_end = v_end,
         next_grant_at = v_next, cancel_at_period_end = false,
         pending_brands = CASE WHEN v_pending_applied THEN NULL ELSE pending_brands END,
         pending_credits = CASE WHEN v_pending_applied THEN NULL ELSE pending_credits END,
         pending_effective_at = CASE WHEN v_pending_applied THEN NULL ELSE pending_effective_at END
   WHERE id = o.account_id;
  FOR b IN
    SELECT * FROM public.credit_buckets
     WHERE account_id = o.account_id AND source IN ('plan','upgrade') AND remaining > 0
       AND expires_at <= v_end AND coalesce(period_start, created_at) < v_start
     ORDER BY expires_at, id
     FOR UPDATE
  LOOP
    UPDATE public.credit_buckets SET remaining = 0 WHERE id = b.id;
    INSERT INTO public.credit_ledger(account_id, kind, credits, available_delta, bucket_id, ref, note)
    VALUES (o.account_id, 'expire', b.remaining, -b.remaining, b.id, b.ref, 'period_rollover');
  END LOOP;
  IF v_credits > 0 THEN
    PERFORM public.billing_grant_credits(o.account_id, 'plan', v_credits,
      'order:' || o.id::text || ':m0', least(v_start + interval '1 month', v_end), v_start, NULL);
  END IF;
  PERFORM public.billing_set_slot_states(o.account_id);
  UPDATE public.billing_orders
     SET status = 'paid', applied_at = now(), updated_at = now()
   WHERE id = o.id;
END $$;

CREATE OR REPLACE FUNCTION public.billing_apply_order_paid(
  p_order uuid, p_payment_id text, p_method text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE o billing_orders; a billing_accounts; b credit_buckets;
  v_account uuid; v_brands integer; v_credits integer; v_interval text; v_currency text;
  v_start timestamptz; v_end timestamptz; v_extra integer; v_apply jsonb;
  v_next timestamptz; v_price bigint; v_tax bigint;
BEGIN
  SELECT * INTO o FROM public.billing_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;
  IF o.status = 'paid' THEN
    RETURN jsonb_build_object('duplicate', true, 'account_id', o.account_id, 'kind', o.kind);
  END IF;
  v_account := o.account_id;
  SELECT * INTO a FROM public.billing_accounts WHERE id = v_account FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account not found'; END IF;
  INSERT INTO public.billing_payments(account_id, provider_payment_id, order_id, subscription_id,
    kind, amount_minor, tax_minor, currency, status, method)
  VALUES (v_account, p_payment_id, o.id, NULL, 'order', o.amount_minor, o.tax_minor,
    o.currency, 'captured', p_method);
  IF o.kind = 'renewal' AND a.current_period_end IS NOT NULL AND a.current_period_end > now() THEN
    UPDATE public.billing_orders
       SET status = 'paid', applied_at = NULL, updated_at = now()
     WHERE id = o.id;
    RETURN jsonb_build_object('duplicate', false, 'deferred', true,
                              'account_id', v_account, 'kind', o.kind);
  END IF;
  UPDATE public.billing_orders
     SET status = 'paid',
         applied_at = CASE WHEN o.kind = 'renewal' THEN NULL ELSE now() END,
         updated_at = now()
   WHERE id = o.id;
  v_apply := o.apply;
  IF o.kind = 'first_period' THEN
    v_brands := coalesce((v_apply->>'brands')::integer, a.brands);
    v_credits := coalesce((v_apply->>'credits')::integer, a.credits_per_month);
    v_interval := coalesce(v_apply->>'interval', a.billing_interval, 'month');
    v_currency := coalesce(v_apply->>'currency', o.currency, a.currency);
    v_start := now();
    v_end := v_start + CASE WHEN v_interval = 'year' THEN interval '1 year' ELSE interval '1 month' END;
    v_next := CASE WHEN v_interval = 'year' THEN v_start + interval '1 month' ELSE NULL END;
    UPDATE public.billing_accounts
       SET status = 'active', billing_mode = 'invoice', billing_interval = v_interval,
           currency = v_currency, brands = v_brands, credits_per_month = v_credits,
           price_minor = o.amount_minor, tax_minor = o.tax_minor,
           current_period_start = v_start, current_period_end = v_end,
           next_grant_at = v_next, cancel_at_period_end = false
     WHERE id = v_account;
    FOR b IN
      SELECT * FROM public.credit_buckets
       WHERE account_id = v_account AND source IN ('plan','upgrade') AND remaining > 0
         AND expires_at <= v_end AND coalesce(period_start, created_at) < v_start
       ORDER BY expires_at, id
       FOR UPDATE
    LOOP
      UPDATE public.credit_buckets SET remaining = 0 WHERE id = b.id;
      INSERT INTO public.credit_ledger(account_id, kind, credits, available_delta, bucket_id, ref, note)
      VALUES (v_account, 'expire', b.remaining, -b.remaining, b.id, b.ref, 'period_rollover');
    END LOOP;
    IF v_credits > 0 THEN
      PERFORM public.billing_grant_credits(v_account, 'plan', v_credits,
        'order:' || o.id::text || ':m0', least(v_start + interval '1 month', v_end), v_start, NULL);
    END IF;
  ELSIF o.kind = 'renewal' THEN
    PERFORM public.billing_apply_renewal_locked(o.id, NULL);
  ELSIF o.kind = 'upgrade' THEN
    v_brands := coalesce((v_apply->>'brands')::integer, a.brands);
    v_credits := coalesce((v_apply->>'credits')::integer, a.credits_per_month);
    v_extra := coalesce((v_apply->>'extraCredits')::integer, 0);
    v_price := coalesce((v_apply->>'priceMinor')::bigint, a.price_minor);
    v_tax := coalesce((v_apply->>'taxMinor')::bigint, a.tax_minor);
    UPDATE public.billing_accounts
       SET brands = v_brands, credits_per_month = v_credits,
           price_minor = v_price, tax_minor = v_tax,
           pending_brands = NULL, pending_credits = NULL, pending_effective_at = NULL
     WHERE id = v_account;
    IF v_extra > 0 THEN
      PERFORM public.billing_grant_credits(v_account, 'upgrade', v_extra,
        'order:' || o.id::text,
        coalesce(a.current_period_end, now() + interval '1 month'),
        a.current_period_start, NULL);
    END IF;
  ELSIF o.kind = 'topup' THEN
    v_credits := coalesce((v_apply->>'credits')::integer, 0);
    IF v_credits > 0 THEN
      PERFORM public.billing_grant_credits(v_account, 'topup', v_credits,
        'order:' || o.id::text, now() + interval '12 months', NULL, NULL);
    END IF;
  END IF;
  PERFORM public.billing_set_slot_states(v_account);
  RETURN jsonb_build_object('duplicate', false, 'account_id', v_account, 'kind', o.kind);
END $$;

-- Applies paid-but-unapplied renewal orders whose account period has ended.
-- One order per account, oldest first; returns the number applied.
CREATE OR REPLACE FUNCTION public.billing_apply_due_renewals(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r record; o billing_orders; a billing_accounts;
  v_count integer := 0;
BEGIN
  FOR r IN
    WITH ranked AS (
      SELECT o2.id, o2.created_at,
             row_number() OVER (PARTITION BY o2.account_id ORDER BY o2.created_at, o2.id) AS rn
        FROM public.billing_orders o2
        JOIN public.billing_accounts a2 ON a2.id = o2.account_id
       WHERE o2.kind = 'renewal' AND o2.status = 'paid' AND o2.applied_at IS NULL
         AND a2.current_period_end IS NOT NULL
         AND a2.current_period_end <= p_now
    )
    SELECT id FROM ranked WHERE rn = 1 ORDER BY created_at, id
  LOOP
    SELECT * INTO o FROM public.billing_orders WHERE id = r.id FOR UPDATE;
    IF NOT FOUND OR o.kind <> 'renewal' OR o.status <> 'paid' OR o.applied_at IS NOT NULL THEN
      CONTINUE;
    END IF;
    SELECT * INTO a FROM public.billing_accounts WHERE id = o.account_id FOR UPDATE;
    IF NOT FOUND OR a.current_period_end IS NULL OR a.current_period_end > p_now THEN
      CONTINUE;
    END IF;
    PERFORM public.billing_apply_renewal_locked(o.id, a.current_period_end);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;

CREATE OR REPLACE FUNCTION public.billing_monthly_grants(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SET search_path = public AS $$
DECLARE a billing_accounts; b credit_buckets; v_count integer := 0;
  v_ref text; v_next timestamptz; v_grant jsonb;
BEGIN
  FOR a IN
    SELECT * FROM public.billing_accounts ac
     WHERE ac.status IN ('active','past_due','comped')
       AND ac.next_grant_at IS NOT NULL AND ac.next_grant_at <= p_now
       AND (ac.status = 'comped'
            OR ac.billing_interval IS DISTINCT FROM 'year'
            OR ac.current_period_end IS NULL
            OR ac.next_grant_at < ac.current_period_end)
     ORDER BY ac.next_grant_at, ac.id
     FOR UPDATE
  LOOP
    FOR b IN
      SELECT * FROM public.credit_buckets cb
       WHERE cb.account_id = a.id AND cb.source = 'plan' AND cb.remaining > 0
         AND cb.expires_at <= p_now
       ORDER BY cb.expires_at, cb.id
       FOR UPDATE
    LOOP
      UPDATE public.credit_buckets SET remaining = 0 WHERE id = b.id;
      INSERT INTO public.credit_ledger(account_id, kind, credits, available_delta, bucket_id, ref, note)
      VALUES (a.id, 'expire', b.remaining, -b.remaining, b.id, b.ref, 'expired');
    END LOOP;
    v_next := a.next_grant_at;
    IF a.credits_per_month > 0 THEN
      v_ref := 'grant:' || to_char(v_next AT TIME ZONE 'UTC', 'YYYY-MM-DD');
      v_grant := public.billing_grant_credits(a.id, 'plan', a.credits_per_month, v_ref,
        v_next + interval '1 month', v_next, 'monthly grant');
      IF coalesce((v_grant->>'created')::boolean, false) THEN v_count := v_count + 1; END IF;
    END IF;
    UPDATE public.billing_accounts
       SET next_grant_at = v_next + interval '1 month'
     WHERE id = a.id;
  END LOOP;
  RETURN v_count;
END $$;

CREATE OR REPLACE FUNCTION public.billing_account_spend(p_default_since timestamptz)
RETURNS TABLE(account_id uuid, spent_usd numeric)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT a.id AS account_id,
         coalesce(sum(l.accounted_usd), 0)::numeric AS spent_usd
    FROM public.billing_accounts a
    LEFT JOIN public.billing_account_workspaces w ON w.account_id = a.id
    LEFT JOIN public.spend_ledger l ON l.brand_key = w.brand_key
      AND l.occurred_at >= coalesce(a.current_period_start, p_default_since)
   GROUP BY a.id;
$$;

REVOKE ALL ON FUNCTION public.billing_set_slot_states(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_attach_workspace(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_on_owner_membership() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_account_for_brand(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_choose_active_brands(uuid, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_apply_subscription_charge(text, text, bigint, bigint, text, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_apply_order_paid(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_apply_renewal_locked(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_apply_due_renewals(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_monthly_grants(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_account_spend(timestamptz) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.billing_set_slot_states(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_attach_workspace(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_on_owner_membership() TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_account_for_brand(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_choose_active_brands(uuid, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_apply_subscription_charge(text, text, bigint, bigint, text, text, timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_apply_order_paid(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_apply_renewal_locked(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_apply_due_renewals(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_monthly_grants(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.billing_account_spend(timestamptz) TO service_role;
