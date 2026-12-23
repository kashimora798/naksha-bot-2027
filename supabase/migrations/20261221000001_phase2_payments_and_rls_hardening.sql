-- ============================================================================
-- Step 1: Phase 2 DB-responsive Cashfree payment ledger, configurable pricing,
-- atomic settlement & household credit RPCs, and platform RLS hardening.
--
-- Safe & idempotent: designed to run cleanly on both fresh and existing DBs.
-- ============================================================================

-- ─── 1) Shared HLB normalization helper ──────────────────────────────────────
-- Canonicalizes "HLB 0042", "hlb-0042", " 0042 " -> "0042" so billing, trials,
-- and credits never split across formatting variants of the same HLB.
create or replace function public.normalize_phase2_hlb(raw_hlb text)
returns text
language sql
immutable
strict
set search_path = public
as $$
  select regexp_replace(
    upper(regexp_replace(trim(raw_hlb), '^HLB[\s\-_:]*', '', 'i')),
    '\s+',
    '',
    'g'
  );
$$;

-- ─── 2) Configurable pricing catalog: public.phase2_plans ────────────────────
-- Pricing and household pack size live in the DB so future price/pack updates
-- take effect without redeploying frontend or edge functions.
create table if not exists public.phase2_plans (
  plan_code               text primary key,
  display_name            text not null,
  price_paise             integer not null check (price_paise > 0),
  households_per_pack     integer not null check (households_per_pack > 0),
  trial_households_per_hlb integer not null default 10 check (trial_households_per_hlb >= 0),
  members_per_household   integer not null default 10 check (members_per_household > 0),
  currency                text not null default 'INR' check (currency = 'INR'),
  is_active               boolean not null default true,
  updated_at              timestamptz not null default now()
);

insert into public.phase2_plans (
  plan_code,
  display_name,
  price_paise,
  households_per_pack,
  trial_households_per_hlb,
  members_per_household,
  currency,
  is_active
)
values (
  'pack_100',
  '100 Household Scan Pack',
  29900,
  100,
  10,
  10,
  'INR',
  true
)
on conflict (plan_code) do nothing;

alter table public.phase2_plans enable row level security;

drop policy if exists "phase2_plans_select_active" on public.phase2_plans;
create policy "phase2_plans_select_active"
  on public.phase2_plans for select
  using (is_active = true or public.is_admin());

-- Admin-only RPC to adjust Phase 2 pricing / pack size in DB without redeploy.
create or replace function public.admin_update_phase2_plan(
  p_plan_code               text,
  p_price_paise             integer,
  p_households_per_pack     integer default null,
  p_trial_households_per_hlb integer default null,
  p_members_per_household   integer default null,
  p_display_name            text default null,
  p_is_active               boolean default null
)
returns public.phase2_plans
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.phase2_plans;
begin
  if not public.is_admin() then
    raise exception 'Access denied: admin only' using errcode = 'insufficient_privilege';
  end if;
  if p_price_paise is null or p_price_paise <= 0 then
    raise exception 'price_paise must be positive';
  end if;

  update public.phase2_plans
  set
    price_paise              = p_price_paise,
    households_per_pack      = coalesce(p_households_per_pack, households_per_pack),
    trial_households_per_hlb = coalesce(p_trial_households_per_hlb, trial_households_per_hlb),
    members_per_household    = coalesce(p_members_per_household, members_per_household),
    display_name             = coalesce(nullif(trim(p_display_name), ''), display_name),
    is_active                = coalesce(p_is_active, is_active),
    updated_at               = now()
  where plan_code = p_plan_code
  returning * into v_plan;

  if not found then
    raise exception 'Plan % not found', p_plan_code;
  end if;

  return v_plan;
end;
$$;

revoke execute on function public.admin_update_phase2_plan(text, integer, integer, integer, integer, text, boolean) from public, anon;
grant  execute on function public.admin_update_phase2_plan(text, integer, integer, integer, integer, text, boolean) to authenticated;

-- ─── 3) Harden public.phase2_entitlements ────────────────────────────────────
alter table public.phase2_entitlements
  add column if not exists paid_credits_used integer not null default 0 check (paid_credits_used >= 0);

alter table public.phase2_entitlements
  add column if not exists packs_purchased integer not null default 0 check (packs_purchased >= 0);

-- Tighten client INSERT policy (blocks forging trial_limit / payment_status)
drop policy if exists "Users can create their own phase 2 entitlements" on public.phase2_entitlements;
create policy "Users can create their own phase 2 entitlements"
  on public.phase2_entitlements for insert
  with check (
    auth.uid() = user_id
    and paid = false
    and paid_credits = 0
    and paid_credits_used = 0
    and packs_purchased = 0
    and trial_used = 0
    and payment_status = 'trial'
    and payment_id is null
    and payment_session_id is null
  );

drop policy if exists "phase2_entitlements_admin_select" on public.phase2_entitlements;
create policy "phase2_entitlements_admin_select"
  on public.phase2_entitlements for select
  using (public.is_admin());

-- SECURITY INVOKER trigger so current_user reflects the PostgREST caller role.
create or replace function public.guard_phase2_entitlements()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_norm_hlb text;
  v_default_trial integer;
begin
  v_norm_hlb := public.normalize_phase2_hlb(new.hlb);
  if v_norm_hlb is null or char_length(v_norm_hlb) < 1 or char_length(v_norm_hlb) > 30 then
    raise exception 'A valid HLB (1-30 chars) is required';
  end if;
  new.hlb := v_norm_hlb;

  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    if tg_op = 'INSERT' then
      select coalesce(trial_households_per_hlb, 10)
      into v_default_trial
      from public.phase2_plans
      where plan_code = 'pack_100' and is_active = true
      limit 1;

      new.trial_used         := 0;
      new.trial_limit        := coalesce(v_default_trial, 10);
      new.paid_credits       := 0;
      new.paid_credits_used  := 0;
      new.packs_purchased    := 0;
      new.paid               := false;
      new.payment_id         := null;
      new.payment_session_id := null;
      new.payment_status     := 'trial';
    elsif tg_op = 'UPDATE' then
      raise exception
        'phase2_entitlements can only be updated by server RPCs, not by %', current_user
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_phase2_entitlements on public.phase2_entitlements;
create trigger trg_guard_phase2_entitlements
  before insert or update on public.phase2_entitlements
  for each row execute procedure public.guard_phase2_entitlements();

-- ─── 4) Immutable per-attempt order ledger: public.phase2_orders ─────────────
-- Every checkout attempt creates a permanent order row BEFORE calling Cashfree.
-- Retries never overwrite earlier orders, and top-up packs are naturally supported.
create table if not exists public.phase2_orders (
  order_id            text primary key,
  user_id             uuid not null references auth.users(id) on delete cascade,
  entitlement_id      uuid not null references public.phase2_entitlements(id) on delete cascade,
  hlb                 text not null check (char_length(trim(hlb)) between 1 and 30),
  plan_code           text not null references public.phase2_plans(plan_code),
  amount_paise        integer not null check (amount_paise > 0),
  currency            text not null default 'INR' check (currency = 'INR'),
  households_granted  integer not null check (households_granted > 0),
  cashfree_mode       text not null default 'sandbox' check (cashfree_mode in ('sandbox', 'production')),
  cashfree_session_id text,
  status              text not null default 'created'
                      check (status in ('created', 'pending', 'paid', 'failed', 'expired', 'cancelled', 'abandoned')),
  cf_payment_id       text,
  settled_at          timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists idx_phase2_orders_user_created
  on public.phase2_orders (user_id, created_at desc);
create index if not exists idx_phase2_orders_entitlement_created
  on public.phase2_orders (entitlement_id, created_at desc);
create index if not exists idx_phase2_orders_status
  on public.phase2_orders (status);

alter table public.phase2_orders enable row level security;

drop policy if exists "phase2_orders_select_own" on public.phase2_orders;
create policy "phase2_orders_select_own"
  on public.phase2_orders for select
  using (auth.uid() = user_id or public.is_admin());

-- No client INSERT / UPDATE / DELETE policies — service_role only.

-- ─── 5) Extend payment_events ledger to include 'phase2' + deduplicate ───────
do $$
declare
  v_conname text;
begin
  select c.conname into v_conname
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'payment_events'
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%source_type%';

  if v_conname is not null then
    execute format('alter table public.payment_events drop constraint %I', v_conname);
  end if;
end $$;

alter table public.payment_events
  add constraint payment_events_source_type_check
  check (source_type in ('map', 'live_session', 'donation', 'upi', 'phase2'));

-- Deduplicate any prior duplicate (source_type, payment_id) before adding unique index.
delete from public.payment_events a
using public.payment_events b
where a.payment_id is not null
  and a.source_type = b.source_type
  and a.payment_id = b.payment_id
  and (a.created_at > b.created_at or (a.created_at = b.created_at and a.id > b.id));

create unique index if not exists idx_payment_events_source_payment_unique
  on public.payment_events (source_type, payment_id)
  where payment_id is not null;

-- Make record_payment_event idempotent on (source_type, payment_id).
create or replace function public.record_payment_event(
  p_source_type    text,
  p_source_id      uuid,
  p_amount_paise   integer,
  p_payment_id     text default null,
  p_payment_method text default 'cashfree',
  p_note           text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if p_payment_id is not null then
    insert into public.payment_events (source_type, source_id, amount_paise, payment_id, payment_method, note)
    values (p_source_type, p_source_id, p_amount_paise, p_payment_id, p_payment_method, p_note)
    on conflict (source_type, payment_id) where payment_id is not null do nothing
    returning id into v_id;

    if v_id is null then
      select id into v_id
      from public.payment_events
      where source_type = p_source_type and payment_id = p_payment_id
      limit 1;
    end if;
  else
    insert into public.payment_events (source_type, source_id, amount_paise, payment_id, payment_method, note)
    values (p_source_type, p_source_id, p_amount_paise, null, p_payment_method, p_note)
    returning id into v_id;
  end if;

  return v_id;
end;
$$;

revoke execute on function public.record_payment_event(text, uuid, integer, text, text, text) from public, anon, authenticated;
grant  execute on function public.record_payment_event(text, uuid, integer, text, text, text) to service_role;

-- ─── 6) Atomic Phase 2 order settlement & terminal status RPCs ───────────────
create or replace function public.settle_phase2_order(
  p_order_id          text,
  p_paid_amount_paise integer,
  p_paid_currency     text,
  p_cf_payment_id     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order       public.phase2_orders;
  v_entitlement public.phase2_entitlements;
begin
  select * into v_order
  from public.phase2_orders
  where order_id = p_order_id
  for update;

  if not found then
    raise exception 'Phase 2 order % not found', p_order_id;
  end if;

  -- Idempotent return if webhook and return-URL verify raced.
  if v_order.status = 'paid' then
    select * into v_entitlement
    from public.phase2_entitlements
    where id = v_order.entitlement_id;

    return jsonb_build_object(
      'settled', true,
      'already_settled', true,
      'order', to_jsonb(v_order),
      'entitlement', to_jsonb(v_entitlement)
    );
  end if;

  if upper(coalesce(p_paid_currency, '')) <> upper(v_order.currency) then
    raise exception 'Currency mismatch for order %: expected %, got %',
      p_order_id, v_order.currency, coalesce(p_paid_currency, 'NULL');
  end if;

  if p_paid_amount_paise is null or p_paid_amount_paise <> v_order.amount_paise then
    raise exception 'Amount mismatch for order %: expected % paise, got % paise',
      p_order_id, v_order.amount_paise, coalesce(p_paid_amount_paise::text, 'NULL');
  end if;

  select * into v_entitlement
  from public.phase2_entitlements
  where id = v_order.entitlement_id
  for update;

  if not found then
    raise exception 'Entitlement % for order % not found', v_order.entitlement_id, p_order_id;
  end if;

  update public.phase2_orders
  set
    status        = 'paid',
    cf_payment_id = coalesce(p_cf_payment_id, cf_payment_id),
    settled_at    = now(),
    updated_at    = now()
  where order_id = p_order_id
  returning * into v_order;

  update public.phase2_entitlements
  set
    paid            = true,
    paid_credits    = paid_credits + v_order.households_granted,
    packs_purchased = packs_purchased + 1,
    payment_id      = v_order.order_id,
    payment_status  = 'paid',
    updated_at      = now()
  where id = v_order.entitlement_id
  returning * into v_entitlement;

  perform public.record_payment_event(
    'phase2',
    v_order.entitlement_id,
    v_order.amount_paise,
    v_order.order_id,
    'cashfree',
    format('Phase 2 %s (%s households) for HLB %s [%s]',
      v_order.plan_code, v_order.households_granted, v_order.hlb, v_order.cashfree_mode)
  );

  return jsonb_build_object(
    'settled', true,
    'already_settled', false,
    'order', to_jsonb(v_order),
    'entitlement', to_jsonb(v_entitlement)
  );
end;
$$;

revoke execute on function public.settle_phase2_order(text, integer, text, text) from public, anon, authenticated;
grant  execute on function public.settle_phase2_order(text, integer, text, text) to service_role;

-- Guarded terminal-status transition: never downgrades a paid order or paid HLB.
create or replace function public.mark_phase2_order_terminal(
  p_order_id text,
  p_status   text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.phase2_orders;
begin
  if p_status not in ('failed', 'expired', 'cancelled', 'abandoned') then
    raise exception 'Invalid terminal status: %', p_status;
  end if;

  select * into v_order
  from public.phase2_orders
  where order_id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('updated', false, 'reason', 'not_found');
  end if;

  if v_order.status = 'paid' then
    return jsonb_build_object('updated', false, 'reason', 'already_paid', 'order', to_jsonb(v_order));
  end if;

  if v_order.status in ('created', 'pending') then
    update public.phase2_orders
    set status = p_status, updated_at = now()
    where order_id = p_order_id
    returning * into v_order;

    -- Only reflect failure on entitlement if it has never been paid and points to this order.
    update public.phase2_entitlements
    set payment_status = p_status, updated_at = now()
    where id = v_order.entitlement_id
      and paid = false
      and payment_id = p_order_id;

    return jsonb_build_object('updated', true, 'order', to_jsonb(v_order));
  end if;

  return jsonb_build_object('updated', false, 'reason', 'already_terminal', 'order', to_jsonb(v_order));
end;
$$;

revoke execute on function public.mark_phase2_order_terminal(text, text) from public, anon, authenticated;
grant  execute on function public.mark_phase2_order_terminal(text, text) to service_role;

-- ─── 7) Idempotent household credit consumption (trial-first, then paid) ─────
create table if not exists public.phase2_credit_consumptions (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users(id) on delete cascade,
  entitlement_id      uuid not null references public.phase2_entitlements(id) on delete cascade,
  hlb                 text not null,
  household_client_id text not null check (char_length(trim(household_client_id)) between 1 and 120),
  method              text not null check (method in ('trial', 'paid')),
  created_at          timestamptz not null default now(),
  unique (user_id, hlb, household_client_id)
);

create index if not exists idx_phase2_consumptions_entitlement
  on public.phase2_credit_consumptions (entitlement_id, created_at desc);

alter table public.phase2_credit_consumptions enable row level security;

drop policy if exists "phase2_consumptions_select_own" on public.phase2_credit_consumptions;
create policy "phase2_consumptions_select_own"
  on public.phase2_credit_consumptions for select
  using (auth.uid() = user_id or public.is_admin());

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
  v_uid           uuid := auth.uid();
  v_hlb           text;
  v_household_id  text;
  v_default_trial integer;
  v_entitlement   public.phase2_entitlements;
  v_existing      public.phase2_credit_consumptions;
  v_method        text;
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

  select coalesce(trial_households_per_hlb, 10)
  into v_default_trial
  from public.phase2_plans
  where plan_code = 'pack_100' and is_active = true
  limit 1;

  insert into public.phase2_entitlements (
    user_id, hlb, trial_used, trial_limit, paid_credits, paid_credits_used, packs_purchased, paid, payment_status
  )
  values (
    v_uid, v_hlb, 0, coalesce(v_default_trial, 10), 0, 0, 0, false, 'trial'
  )
  on conflict (user_id, hlb) do nothing;

  select * into v_entitlement
  from public.phase2_entitlements
  where user_id = v_uid and hlb = v_hlb
  for update;

  -- Idempotency: if this household already consumed a credit, do not double-charge.
  select * into v_existing
  from public.phase2_credit_consumptions
  where user_id = v_uid and hlb = v_hlb and household_client_id = v_household_id;

  if found then
    return jsonb_build_object(
      'ok', true,
      'already_consumed', true,
      'method', v_existing.method,
      'entitlement', to_jsonb(v_entitlement)
    );
  end if;

  if v_entitlement.trial_used < v_entitlement.trial_limit then
    v_method := 'trial';
    update public.phase2_entitlements
    set trial_used = trial_used + 1, updated_at = now()
    where id = v_entitlement.id
    returning * into v_entitlement;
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
      'entitlement', to_jsonb(v_entitlement)
    );
  end if;

  insert into public.phase2_credit_consumptions (user_id, entitlement_id, hlb, household_client_id, method)
  values (v_uid, v_entitlement.id, v_hlb, v_household_id, v_method);

  return jsonb_build_object(
    'ok', true,
    'already_consumed', false,
    'method', v_method,
    'entitlement', to_jsonb(v_entitlement)
  );
end;
$$;

revoke execute on function public.consume_phase2_household_credit(text, text) from public, anon;
grant  execute on function public.consume_phase2_household_credit(text, text) to authenticated;

-- ─── 8) Platform RLS & INSERT-forgery hardening (Phase 1 tables) ─────────────

-- 8a) projects: guard INSERT against forged payment/regen fields, and guard user_id transfer on UPDATE.
create or replace function public.guard_projects_payment()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    if tg_op = 'INSERT' then
      if coalesce(new.payment_status, 'unpaid') <> 'unpaid'
         or new.payment_id is not null
         or coalesce(new.regen_allowance, 1) > 1
         or coalesce(new.regen_used, 0) > 0 then
        raise exception
          'payment/regen fields are server-controlled on insert and cannot be forged by %', current_user
          using errcode = 'insufficient_privilege';
      end if;
    elsif tg_op = 'UPDATE' then
      if (new.user_id is distinct from old.user_id)
         or (new.payment_status  is distinct from old.payment_status)
         or (new.payment_id      is distinct from old.payment_id)
         or (new.regen_allowance is distinct from old.regen_allowance)
         or (new.regen_used      is distinct from old.regen_used) then
        raise exception
          'ownership/payment/regen fields are server-controlled and cannot be changed by %', current_user
          using errcode = 'insufficient_privilege';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_projects_payment on public.projects;
create trigger trg_guard_projects_payment
  before insert or update on public.projects
  for each row execute procedure public.guard_projects_payment();

-- Add missing WITH CHECK to projects_update_own (from project_assignments migration)
drop policy if exists "projects_update_own" on public.projects;
create policy "projects_update_own" on public.projects
  for update
  using (
    user_id::text = (select auth.uid())::text
    or exists (
      select 1 from public.project_assignments pa
      where pa.project_id = public.projects.id and pa.user_id = (select auth.uid())
    )
  )
  with check (
    user_id::text = (select auth.uid())::text
    or exists (
      select 1 from public.project_assignments pa
      where pa.project_id = public.projects.id and pa.user_id = (select auth.uid())
    )
  );

-- 8b) live_exports: guard INSERT against forged payment/regen fields.
create or replace function public.guard_live_exports_payment()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    if tg_op = 'INSERT' then
      if coalesce(new.payment_status, 'unpaid') <> 'unpaid'
         or new.payment_id is not null
         or coalesce(new.regen_allowance, 1) > 1
         or coalesce(new.regen_used, 0) > 0 then
        raise exception
          'payment/regen fields are server-controlled on insert and cannot be forged by %', current_user
          using errcode = 'insufficient_privilege';
      end if;
    elsif tg_op = 'UPDATE' then
      if (new.payment_status  is distinct from old.payment_status)
         or (new.payment_id      is distinct from old.payment_id)
         or (new.regen_allowance is distinct from old.regen_allowance)
         or (new.regen_used      is distinct from old.regen_used) then
        raise exception
          'payment/regen fields are server-controlled and cannot be changed by %', current_user
          using errcode = 'insufficient_privilege';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_live_exports_payment on public.live_exports;
create trigger trg_guard_live_exports_payment
  before insert or update on public.live_exports
  for each row execute procedure public.guard_live_exports_payment();

-- 8c) user_profiles: guard INSERT against self-promoting is_admin = true.
create or replace function public.guard_user_profiles_admin()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    if tg_op = 'INSERT' and coalesce(new.is_admin, false) = true then
      raise exception
        'is_admin is server-controlled and cannot be set on insert by %', current_user
        using errcode = 'insufficient_privilege';
    elsif tg_op = 'UPDATE' and new.is_admin is distinct from old.is_admin then
      raise exception
        'is_admin is server-controlled and cannot be changed by %', current_user
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_user_profiles_admin on public.user_profiles;
create trigger trg_guard_user_profiles_admin
  before insert or update on public.user_profiles
  for each row execute procedure public.guard_user_profiles_admin();

-- 8d) donations: prevent forged is_paid=true inserts (which previously spammed public announcements).
alter table public.donations add column if not exists is_paid boolean default false;
alter table public.donations add column if not exists payment_id text;
alter table public.donations add column if not exists payment_session_id text;
alter table public.donations add column if not exists payment_status text default 'unpaid';

drop policy if exists "Allow public insert on donations" on public.donations;
create policy "Allow public insert on donations"
  on public.donations
  for insert
  with check (
    coalesce(is_paid, false) = false
    and coalesce(payment_status, 'unpaid') in ('unpaid', 'pending', 'created')
    and payment_id is null
    and payment_session_id is null
  );

create or replace function public.guard_donations_payment()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    if tg_op = 'INSERT' then
      new.is_paid            := false;
      new.payment_status     := 'unpaid';
      new.payment_id         := null;
      new.payment_session_id := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_donations_payment on public.donations;
create trigger trg_guard_donations_payment
  before insert on public.donations
  for each row execute procedure public.guard_donations_payment();
