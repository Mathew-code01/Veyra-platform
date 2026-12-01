-- Veyra Platform: subscription usage allowances, exchange rate history,
-- and admin price book audit trail.
--
-- This migration extends the existing plans table with usage allowance
-- configuration, adds exchange rate rate history for audit and caching,
-- and adds an admin pricing audit trail for all commercial changes.
--
-- All money values remain integer minor units. No production prices are
-- seeded here.

-- ---------------------------------------------------------------------------
-- Plans: usage allowance configuration
-- ---------------------------------------------------------------------------

-- Maximum duration of a single interview/session in seconds (null = no limit)
alter table public.plans
  add column if not exists max_session_seconds integer
  check (max_session_seconds is null or max_session_seconds > 0);

-- Total included cloud AI usage in seconds per billing period (null = unlimited)
alter table public.plans
  add column if not exists included_usage_seconds integer
  check (included_usage_seconds is null or included_usage_seconds > 0);

-- Model-specific usage multipliers (JSONB: modelId -> multiplier bps)
-- A multiplier of 10000 = 1x (base cost). 20000 = 2x (premium model costs double).
alter table public.plans
  add column if not exists model_usage_multipliers jsonb
  check (model_usage_multipliers is null or jsonb_typeof(model_usage_multipliers) = 'object');

-- Whether additional credits can be purchased on top of this plan
alter table public.plans
  add column if not exists credits_purchasable boolean not null default true;

-- Whether the plan is available in a particular region (null = all regions)
alter table public.plans
  add column if not exists region_restricted boolean not null default false;

-- Regions where the plan is available (JSONB array of ISO country codes, empty = all)
alter table public.plans
  add column if not exists available_regions jsonb
  check (available_regions is null or jsonb_typeof(available_regions) = 'array');

-- ---------------------------------------------------------------------------
-- Exchange rate history: persisted rate cache for audit and fallback
-- ---------------------------------------------------------------------------

create table if not exists public.exchange_rate_history (
  id uuid primary key default gen_random_uuid(),
  base_currency text not null check (length(base_currency) = 3),
  target_currency text not null check (length(target_currency) = 3),
  rate numeric not null check (rate > 0),
  source text not null,
  fetched_at timestamptz not null default now(),
  expires_at timestamptz not null,
  unique (base_currency, target_currency, source)
);

create index if not exists idx_exchange_rate_history_lookup
  on public.exchange_rate_history(base_currency, target_currency, expires_at desc);

alter table public.exchange_rate_history enable row level security;

-- Exchange rates are readable by all authenticated users for display purposes.
create policy exchange_rate_history_read_all on public.exchange_rate_history
  for select using (auth.uid() is not null);

-- ---------------------------------------------------------------------------
-- Admin pricing audit trail
-- ---------------------------------------------------------------------------

create table if not exists public.admin_pricing_audit (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null references public.profiles(id) on delete cascade,
  action text not null check (action in (
    'price_book_created',
    'price_book_updated',
    'price_book_published',
    'price_book_archived',
    'plan_price_updated',
    'plan_allowance_updated',
    'plan_region_updated',
    'tier_created',
    'tier_updated',
    'tier_deleted',
    'preset_created',
    'preset_updated',
    'preset_deleted',
    'exchange_rate_provider_updated',
    'refund_processed',
    'reversal_processed'
  )),
  target_type text not null, -- 'plan', 'price_book', 'tier', 'preset', 'exchange_rate'
  target_id text not null,
  region text,
  currency text,
  previous_value jsonb,
  new_value jsonb,
  reason text,
  created_at timestamptz not null default now()
);

create index if not exists idx_admin_pricing_audit_admin
  on public.admin_pricing_audit(admin_user_id, created_at desc);

create index if not exists idx_admin_pricing_audit_target
  on public.admin_pricing_audit(target_type, target_id);

alter table public.admin_pricing_audit enable row level security;

-- Admins can read their own audit trail; billing role can read all.
create policy admin_pricing_audit_own_read on public.admin_pricing_audit
  for select using (auth.uid() = admin_user_id);

-- ---------------------------------------------------------------------------
-- Subscription usage tracking
-- ---------------------------------------------------------------------------

-- Tracks per-user, per-period cloud usage against their plan allowance.
create table if not exists public.subscription_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  subscription_id uuid not null references public.subscriptions(id) on delete cascade,
  period_start timestamptz not null,
  period_end timestamptz not null,
  used_seconds bigint not null default 0 check (used_seconds >= 0),
  sessions_count integer not null default 0 check (sessions_count >= 0),
  updated_at timestamptz not null default now(),
  unique (user_id, subscription_id, period_start)
);

create index if not exists idx_subscription_usage_user_period
  on public.subscription_usage(user_id, period_start, period_end);

alter table public.subscription_usage enable row level security;

create policy subscription_usage_own_read on public.subscription_usage
  for select using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Refund and reversal records
-- ---------------------------------------------------------------------------

create table if not exists public.payment_refunds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  payment_transaction_id uuid references public.payment_transactions(id) on delete set null,
  credit_purchase_intent_id uuid references public.credit_purchase_intents(id) on delete set null,
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null check (length(currency) = 3),
  status text not null check (status in ('pending', 'succeeded', 'failed', 'reversed')),
  provider_refund_id text,
  reason text,
  processed_by uuid references public.profiles(id) on delete set null,
  processed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_payment_refunds_user
  on public.payment_refunds(user_id, created_at desc);

alter table public.payment_refunds enable row level security;

create policy payment_refunds_own_read on public.payment_refunds
  for select using (auth.uid() = user_id);
