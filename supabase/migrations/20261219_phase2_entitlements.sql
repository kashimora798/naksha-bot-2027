-- Phase 2 scan allowances are owned by the user and scoped to one HLB.
-- Amounts and paid-credit grants are written only by service-role edge functions.
create table if not exists public.phase2_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  hlb text not null check (char_length(trim(hlb)) between 1 and 30),
  trial_used integer not null default 0 check (trial_used >= 0),
  trial_limit integer not null default 10 check (trial_limit >= 0),
  paid_credits integer not null default 0 check (paid_credits >= 0),
  paid boolean not null default false,
  payment_id text,
  payment_session_id text,
  payment_status text not null default 'trial',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, hlb)
);

create index if not exists phase2_entitlements_user_hlb_idx
  on public.phase2_entitlements (user_id, hlb);
create index if not exists phase2_entitlements_payment_id_idx
  on public.phase2_entitlements (payment_id);

alter table public.phase2_entitlements enable row level security;

drop policy if exists "Users can view their own phase 2 entitlements" on public.phase2_entitlements;
create policy "Users can view their own phase 2 entitlements"
  on public.phase2_entitlements for select
  using (auth.uid() = user_id);

-- Clients may create a trial row, but cannot grant themselves paid credits.
drop policy if exists "Users can create their own phase 2 entitlements" on public.phase2_entitlements;
create policy "Users can create their own phase 2 entitlements"
  on public.phase2_entitlements for insert
  with check (auth.uid() = user_id and paid = false and paid_credits = 0);

-- No client update policy: payment and usage changes go through service role.
