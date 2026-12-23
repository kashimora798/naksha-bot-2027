-- Phase 2: Account-wide pool of 10 free household credits across all 3 HLBs.
--
-- Previously each HLB received its own trial_limit = 10 (up to 3 × 10 = 30 free
-- households per account). This migration enforces ONE shared free pool of 10
-- households total per user account across all HLBs:
--   - Creating a household on HLB A, B, or C draws from the same 10-household
--     free pool (serialized via a per-user advisory lock so concurrent devices
--     cannot spend the 10th free household twice).
--   - Once sum(trial_used) across all HLBs for that user reaches 10, creating
--     any new household requires paid_credits > 0 on that HLB.
--   - Adding/scanning up to 10 distinct people inside an already-allocated
--     household never spends another credit.

create or replace function public.phase2_account_trial_limit()
returns integer
language sql
stable
set search_path = public
as $$
  select coalesce(
    (
      select p.trial_households_per_hlb
      from public.phase2_plans p
      where p.plan_code = 'pack_100' and p.is_active = true
      limit 1
    ),
    10
  );
$$;

revoke execute on function public.phase2_account_trial_limit() from public, anon;
grant  execute on function public.phase2_account_trial_limit() to authenticated, service_role;

create or replace function public.consume_phase2_household_credit(
  p_hlb                 text,
  p_household_client_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid                 uuid := auth.uid();
  v_hlb                 text;
  v_household_id        text;
  v_account_trial_limit integer;
  v_account_trial_used  integer;
  v_entitlement         public.phase2_entitlements;
  v_existing            public.phase2_credit_consumptions;
  v_method              text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = 'insufficient_privilege';
  end if;

  v_hlb := public.normalize_phase2_hlb(p_hlb);
  v_household_id := trim(coalesce(p_household_client_id, ''));
  if v_hlb is null or char_length(v_hlb) < 1 or char_length(v_hlb) > 30 then
    raise exception 'A valid HLB is required';
  end if;
  if char_length(v_household_id) < 1 or char_length(v_household_id) > 120 then
    raise exception 'A valid household_client_id is required';
  end if;

  -- Serialise concurrent household allocations for the SAME account across ALL HLBs.
  perform pg_advisory_xact_lock(hashtext('phase2_account_trial:' || v_uid::text));

  v_account_trial_limit := public.phase2_account_trial_limit();

  insert into public.phase2_entitlements (
    user_id, hlb, trial_used, trial_limit, paid_credits, paid_credits_used, packs_purchased, paid, payment_status
  )
  values (
    v_uid, v_hlb, 0, v_account_trial_limit, 0, 0, 0, false, 'trial'
  )
  on conflict (user_id, hlb) do nothing;

  select * into v_entitlement
  from public.phase2_entitlements
  where user_id = v_uid and hlb = v_hlb
  for update;

  -- Idempotency: if this household already consumed a credit, never double-charge.
  select * into v_existing
  from public.phase2_credit_consumptions
  where user_id = v_uid and hlb = v_hlb and household_client_id = v_household_id;

  if found then
    select coalesce(sum(e.trial_used), 0)::integer
    into v_account_trial_used
    from public.phase2_entitlements e
    where e.user_id = v_uid;

    return jsonb_build_object(
      'ok', true,
      'already_consumed', true,
      'method', v_existing.method,
      'account_trial_used', v_account_trial_used,
      'account_trial_limit', v_account_trial_limit,
      'entitlement', to_jsonb(v_entitlement)
    );
  end if;

  select coalesce(sum(e.trial_used), 0)::integer
  into v_account_trial_used
  from public.phase2_entitlements e
  where e.user_id = v_uid;

  -- Free pool is strictly 10 households TOTAL across all HLBs on this account.
  -- HLBs whose trial_limit was forced to 0 by the 3-HLB cap also cannot draw free trials.
  if v_entitlement.trial_limit > 0 and v_account_trial_used < v_account_trial_limit then
    v_method := 'trial';
    update public.phase2_entitlements
    set trial_used = trial_used + 1, updated_at = now()
    where id = v_entitlement.id
    returning * into v_entitlement;
    v_account_trial_used := v_account_trial_used + 1;
  elsif v_entitlement.paid_credits > 0 then
    v_method := 'paid';
    update public.phase2_entitlements
    set
      paid_credits      = paid_credits - 1,
      paid_credits_used = paid_credits_used + 1,
      updated_at        = now()
    where id = v_entitlement.id
    returning * into v_entitlement;
  else
    return jsonb_build_object(
      'ok', false,
      'error', 'credits_exhausted',
      'account_trial_used', v_account_trial_used,
      'account_trial_limit', v_account_trial_limit,
      'entitlement', to_jsonb(v_entitlement)
    );
  end if;

  insert into public.phase2_credit_consumptions (user_id, entitlement_id, hlb, household_client_id, method)
  values (v_uid, v_entitlement.id, v_hlb, v_household_id, v_method);

  return jsonb_build_object(
    'ok', true,
    'already_consumed', false,
    'method', v_method,
    'account_trial_used', v_account_trial_used,
    'account_trial_limit', v_account_trial_limit,
    'entitlement', to_jsonb(v_entitlement)
  );
end;
$$;

revoke execute on function public.consume_phase2_household_credit(text, text) from public, anon;
grant  execute on function public.consume_phase2_household_credit(text, text) to authenticated;
