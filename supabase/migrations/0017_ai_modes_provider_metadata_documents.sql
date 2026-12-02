-- Veyra account AI modes, provider metadata, and document metadata.
--
-- Secret values are deliberately not accepted or stored in this migration.
-- BYOK secrets remain in the Desktop OS-backed credential vault.

create table if not exists public.account_ai_modes (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  subscription_enabled boolean not null default false,
  credits_enabled boolean not null default false,
  byok_enabled boolean not null default false,
  local_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.account_ai_modes enable row level security;

drop policy if exists account_ai_modes_own_read on public.account_ai_modes;
create policy account_ai_modes_own_read on public.account_ai_modes
  for select using (user_id = auth.uid());

create table if not exists public.provider_credentials_metadata (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  provider_id text not null,
  status text not null check (status in ('configured', 'deleted', 'verification_failed', 'verified')),
  masked_reference text,
  last_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider_id)
);

alter table public.provider_credentials_metadata enable row level security;

drop policy if exists provider_credentials_metadata_own_read on public.provider_credentials_metadata;
create policy provider_credentials_metadata_own_read on public.provider_credentials_metadata
  for select using (user_id = auth.uid());

create table if not exists public.document_metadata (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  filename text not null,
  mime_type text not null,
  byte_size bigint not null check (byte_size >= 0),
  sha256 text not null,
  storage_status text not null check (storage_status in ('metadata_only', 'stored', 'processing', 'ready', 'failed', 'deleted')),
  storage_provider text not null default 'not_configured',
  storage_object_key text,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_document_metadata_user_created
  on public.document_metadata(user_id, created_at desc);

alter table public.document_metadata enable row level security;

drop policy if exists document_metadata_own_all on public.document_metadata;
create policy document_metadata_own_all on public.document_metadata
  for all using (user_id = auth.uid());

create table if not exists public.credit_purchase_intents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null check (length(currency) = 3),
  provider text not null,
  provider_reference text not null unique,
  status text not null check (status in ('pending', 'paid', 'failed', 'refunded')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '1 day'),
  paid_at timestamptz
);

create index if not exists idx_credit_purchase_intents_user_created
  on public.credit_purchase_intents(user_id, created_at desc);

alter table public.credit_purchase_intents enable row level security;

drop policy if exists credit_purchase_intents_owner_read on public.credit_purchase_intents;
create policy credit_purchase_intents_owner_read on public.credit_purchase_intents
  for select using (user_id = auth.uid());

drop trigger if exists account_ai_modes_set_updated_at on public.account_ai_modes;
create trigger account_ai_modes_set_updated_at
  before update on public.account_ai_modes
  for each row execute function public.set_updated_at();

drop trigger if exists provider_credentials_metadata_set_updated_at on public.provider_credentials_metadata;
create trigger provider_credentials_metadata_set_updated_at
  before update on public.provider_credentials_metadata
  for each row execute function public.set_updated_at();

drop trigger if exists document_metadata_set_updated_at on public.document_metadata;
create trigger document_metadata_set_updated_at
  before update on public.document_metadata
  for each row execute function public.set_updated_at();

alter table public.plans drop constraint if exists plans_billing_interval_check;
alter table public.plans add constraint plans_billing_interval_check
  check (billing_interval in ('weekly', 'monthly', 'yearly'));

alter table public.plan_prices drop constraint if exists plan_prices_billing_interval_check;
alter table public.plan_prices add constraint plan_prices_billing_interval_check
  check (billing_interval in ('weekly', 'monthly', 'yearly'));

alter table public.subscriptions drop constraint if exists subscriptions_billing_interval_check;
alter table public.subscriptions add constraint subscriptions_billing_interval_check
  check (billing_interval in ('weekly', 'monthly', 'yearly'));

alter table public.subscription_checkout_intents drop constraint if exists subscription_checkout_intents_billing_interval_check;
alter table public.subscription_checkout_intents add constraint subscription_checkout_intents_billing_interval_check
  check (billing_interval in ('weekly', 'monthly', 'yearly'));
