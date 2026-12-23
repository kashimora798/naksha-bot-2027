-- Phase 2: one HLB per code + max 3 free-trial HLBs per account.
--
-- 1) normalize_phase2_hlb now pads 1–4 digit numeric codes to 4 digits so
--    "42", "042", "HLB 0042" all map to the same HLB "0042" (matches the
--    client-side normalizeHlb in src/lib/phase-two.ts).
-- 2) Each account gets free trial households on at most 3 distinct HLBs
--    (3 × 10 = 30 free households). Any further HLB entitlement row is created
--    with trial_limit = 0 regardless of which code path inserts it (RPC,
--    payment edge function, or direct insert), so the cap cannot be bypassed
--    from the client. Paid scan packs on extra HLBs are unaffected.

create or replace function public.normalize_phase2_hlb(raw_hlb text)
returns text
language sql
immutable
strict
set search_path = public
as $$
  select case
    when v ~ '^[0-9]{1,4}$' then lpad(v, 4, '0')
    else v
  end
  from (
    select regexp_replace(
      upper(regexp_replace(trim(raw_hlb), '^HLB[\s\-_:]*', '', 'i')),
      '\s+',
      '',
      'g'
    ) as v
  ) normalized;
$$;

create or replace function public.phase2_max_free_trial_hlbs()
returns integer
language sql
immutable
set search_path = public
as $$
  select 3;
$$;

create or replace function public.enforce_phase2_free_hlb_cap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_trial_hlbs integer;
begin
  new.hlb := public.normalize_phase2_hlb(new.hlb);

  if coalesce(new.trial_limit, 0) > 0 then
    -- Serialise concurrent first-time inserts for the same account.
    perform pg_advisory_xact_lock(hashtext('phase2_free_hlb_cap:' || new.user_id::text));

    select count(*)
    into v_trial_hlbs
    from public.phase2_entitlements e
    where e.user_id = new.user_id
      and e.trial_limit > 0
      and e.hlb <> new.hlb;

    if v_trial_hlbs >= public.phase2_max_free_trial_hlbs() then
      new.trial_limit := 0;
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function public.enforce_phase2_free_hlb_cap() from public, anon, authenticated;

drop trigger if exists phase2_entitlements_free_hlb_cap on public.phase2_entitlements;
create trigger phase2_entitlements_free_hlb_cap
  before insert on public.phase2_entitlements
  for each row
  execute function public.enforce_phase2_free_hlb_cap();
