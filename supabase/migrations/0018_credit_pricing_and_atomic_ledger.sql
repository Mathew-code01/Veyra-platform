-- Veyra Platform: server-authoritative credit pricing and atomic credit ledger.
--
-- This migration adds:
--   * credit_price_books       - versioned, currency/region scoped price books
--   * credit_price_tiers       - quantity bands with a unit-price discount
--   * credit_package_presets   - optional display presets (quantity only)
--   * credit purchase intent columns for the quoted quantity and price book
--   * atomic SQL functions for grant/reserve/settle/release
--
-- Commercial values are deliberately NOT seeded here. A price book must be
-- created from an approved commercial schedule; an empty catalogue means the
-- public pricing endpoint returns no credit packages, never a synthesized value.
--
-- All money values are integer minor units (kobo/cents/pesewas).

-- ---------------------------------------------------------------------------
-- Price books
-- ---------------------------------------------------------------------------

create table if not exists public.credit_price_books (
  id uuid primary key default gen_random_uuid(),
  region text not null default 'GLOBAL',
  currency text not null check (currency = upper(currency) and length(currency) = 3),
  version integer not null check (version > 0),
  base_unit_price_cents bigint not null check (base_unit_price_cents > 0),
  min_quantity bigint not null check (min_quantity > 0),
  max_quantity bigint not null check (max_quantity >= min_quantity),
  quantity_step bigint not null default 1 check (quantity_step > 0),
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (region, currency, version)
);

-- At most one active book per region/currency.
create unique index if not exists idx_credit_price_books_active_unique
  on public.credit_price_books(region, currency)
  where is_active;

create index if not exists idx_credit_price_books_lookup
  on public.credit_price_books(region, currency, is_active, version desc);

create table if not exists public.credit_price_tiers (
  id uuid primary key default gen_random_uuid(),
  price_book_id uuid not null references public.credit_price_books(id) on delete cascade,
  min_quantity bigint not null check (min_quantity > 0),
  max_quantity bigint check (max_quantity is null or max_quantity >= min_quantity),
  unit_discount_bps integer not null default 0 check (unit_discount_bps >= 0 and unit_discount_bps < 10000),
  label text,
  created_at timestamptz not null default now(),
  unique (price_book_id, min_quantity)
);

create index if not exists idx_credit_price_tiers_book
  on public.credit_price_tiers(price_book_id, min_quantity);

create table if not exists public.credit_package_presets (
  id uuid primary key default gen_random_uuid(),
  price_book_id uuid not null references public.credit_price_books(id) on delete cascade,
  quantity bigint not null check (quantity > 0),
  label text,
  is_featured boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (price_book_id, quantity)
);

create index if not exists idx_credit_package_presets_book
  on public.credit_package_presets(price_book_id, sort_order);

alter table public.credit_price_books enable row level security;
alter table public.credit_price_tiers enable row level security;
alter table public.credit_package_presets enable row level security;

-- Published price books are safe to read. Mutations remain service-role only.
drop policy if exists credit_price_books_public_read on public.credit_price_books;
create policy credit_price_books_public_read on public.credit_price_books
  for select using (is_active);

drop policy if exists credit_price_tiers_public_read on public.credit_price_tiers;
create policy credit_price_tiers_public_read on public.credit_price_tiers
  for select using (
    exists (
      select 1 from public.credit_price_books b
      where b.id = price_book_id and b.is_active
    )
  );

drop policy if exists credit_package_presets_public_read on public.credit_package_presets;
create policy credit_package_presets_public_read on public.credit_package_presets
  for select using (
    exists (
      select 1 from public.credit_price_books b
      where b.id = price_book_id and b.is_active
    )
  );

drop trigger if exists credit_price_books_set_updated_at on public.credit_price_books;
create trigger credit_price_books_set_updated_at
  before update on public.credit_price_books
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Credit purchase intents: quoted quantity and immutable price snapshot
-- ---------------------------------------------------------------------------

alter table public.credit_purchase_intents
  add column if not exists price_book_id uuid references public.credit_price_books(id) on delete set null;
alter table public.credit_purchase_intents
  add column if not exists pricing_version integer;
alter table public.credit_purchase_intents
  add column if not exists credit_quantity bigint;
alter table public.credit_purchase_intents
  add column if not exists unit_price_cents bigint;
alter table public.credit_purchase_intents
  add column if not exists credits_granted_cents bigint;
alter table public.credit_purchase_intents
  add column if not exists provider_event_id text;

create index if not exists idx_credit_purchase_intents_status
  on public.credit_purchase_intents(status, expires_at);

-- ---------------------------------------------------------------------------
-- Atomic credit ledger functions
-- ---------------------------------------------------------------------------
--
-- These functions run with the caller's privileges (service role from the API).
-- They take a row-level lock on the credit account so concurrent reservations
-- cannot overspend. Idempotency keys make retries safe.

create or replace function public.grant_credits_atomic(
  p_user_id uuid,
  p_amount_cents bigint,
  p_idempotency_key text,
  p_reference_type text default null,
  p_reference_id text default null,
  p_description text default null
)
returns table (balance_cents bigint, applied boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_account_id uuid;
  v_balance bigint;
  v_existing bigint;
begin
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'amount must be a positive integer' using errcode = '22023';
  end if;

  if p_idempotency_key is not null then
    select t.balance_after_cents into v_existing
    from credit_ledger_transactions t
    where t.idempotency_key = p_idempotency_key and t.user_id = p_user_id
    limit 1;
    if found then
      return query select v_existing, false;
      return;
    end if;
  end if;

  insert into credit_accounts (user_id, balance_cents, currency)
  values (p_user_id, 0, 'USD')
  on conflict (user_id) do nothing;

  select a.id, a.balance_cents into v_account_id, v_balance
  from credit_accounts a
  where a.user_id = p_user_id
  for update;

  if v_account_id is null then
    raise exception 'credit account could not be created' using errcode = 'P0001';
  end if;

  v_balance := v_balance + p_amount_cents;

  update credit_accounts
  set balance_cents = v_balance, updated_at = now()
  where id = v_account_id;

  insert into credit_ledger_transactions (
    user_id, credit_account_id, type, amount_cents, balance_after_cents,
    idempotency_key, reference_type, reference_id, description
  ) values (
    p_user_id, v_account_id, 'grant', p_amount_cents, v_balance,
    p_idempotency_key, p_reference_type, p_reference_id, p_description
  );

  return query select v_balance, true;
end;
$$;

create or replace function public.reserve_credits_atomic(
  p_user_id uuid,
  p_amount_cents bigint,
  p_idempotency_key text,
  p_reference_type text default null,
  p_reference_id text default null,
  p_expires_in_seconds integer default 300,
  p_description text default null
)
returns table (reservation_id uuid, balance_cents bigint, applied boolean, error_code text)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_account_id uuid;
  v_balance bigint;
  v_reservation_id uuid;
begin
  if p_idempotency_key is null or length(p_idempotency_key) = 0 then
    return query select null::uuid, 0::bigint, false, 'IDEMPOTENCY_KEY_REQUIRED';
    return;
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    return query select null::uuid, 0::bigint, false, 'INVALID_AMOUNT';
    return;
  end if;

  insert into credit_accounts (user_id, balance_cents, currency)
  values (p_user_id, 0, 'USD')
  on conflict (user_id) do nothing;

  select a.id, a.balance_cents into v_account_id, v_balance
  from credit_accounts a
  where a.user_id = p_user_id
  for update;

  select r.id into v_reservation_id
  from usage_reservations r
  where r.idempotency_key = p_idempotency_key and r.user_id = p_user_id
  limit 1;

  if v_reservation_id is not null then
    return query select v_reservation_id, v_balance, false, null::text;
    return;
  end if;

  if v_balance < p_amount_cents then
    return query select null::uuid, v_balance, false, 'INSUFFICIENT_CREDITS';
    return;
  end if;

  v_balance := v_balance - p_amount_cents;

  insert into usage_reservations (
    user_id, credit_account_id, amount_cents, status, expires_at,
    idempotency_key, reference_type, reference_id
  ) values (
    p_user_id, v_account_id, p_amount_cents, 'pending',
    now() + make_interval(secs => greatest(coalesce(p_expires_in_seconds, 300), 1)),
    p_idempotency_key, p_reference_type, p_reference_id
  )
  returning id into v_reservation_id;

  update credit_accounts
  set balance_cents = v_balance, updated_at = now()
  where id = v_account_id;

  insert into credit_ledger_transactions (
    user_id, credit_account_id, type, amount_cents, balance_after_cents,
    idempotency_key, reference_type, reference_id, description
  ) values (
    p_user_id, v_account_id, 'reservation', -p_amount_cents, v_balance,
    p_idempotency_key, p_reference_type, p_reference_id,
    coalesce(p_description, 'Credit reserved')
  );

  return query select v_reservation_id, v_balance, true, null::text;
end;
$$;

create or replace function public.settle_reservation_atomic(
  p_reservation_id uuid,
  p_user_id uuid
)
returns table (ok boolean, balance_cents bigint, error_code text)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_reservation usage_reservations%rowtype;
  v_balance bigint;
begin
  select * into v_reservation
  from usage_reservations
  where id = p_reservation_id and user_id = p_user_id
  for update;

  if not found then
    return query select false, 0::bigint, 'RESERVATION_NOT_FOUND';
    return;
  end if;

  if v_reservation.status <> 'pending' then
    return query select false, 0::bigint, 'RESERVATION_NOT_PENDING';
    return;
  end if;

  select a.balance_cents into v_balance
  from credit_accounts a
  where a.id = v_reservation.credit_account_id;

  update usage_reservations
  set status = 'settled', settled_at = now()
  where id = v_reservation.id;

  insert into credit_ledger_transactions (
    user_id, credit_account_id, type, amount_cents, balance_after_cents,
    reference_type, reference_id, description
  ) values (
    v_reservation.user_id, v_reservation.credit_account_id, 'settlement',
    v_reservation.amount_cents, v_balance,
    v_reservation.reference_type, v_reservation.reference_id,
    'Reservation settled'
  );

  return query select true, v_balance, null::text;
end;
$$;

create or replace function public.release_reservation_atomic(
  p_reservation_id uuid,
  p_user_id uuid
)
returns table (ok boolean, balance_cents bigint, error_code text)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_reservation usage_reservations%rowtype;
  v_balance bigint;
begin
  select * into v_reservation
  from usage_reservations
  where id = p_reservation_id and user_id = p_user_id
  for update;

  if not found then
    return query select false, 0::bigint, 'RESERVATION_NOT_FOUND';
    return;
  end if;

  if v_reservation.status <> 'pending' then
    return query select false, 0::bigint, 'RESERVATION_NOT_PENDING';
    return;
  end if;

  select a.balance_cents into v_balance
  from credit_accounts a
  where a.id = v_reservation.credit_account_id
  for update;

  v_balance := v_balance + v_reservation.amount_cents;

  update usage_reservations
  set status = 'released', released_at = now()
  where id = v_reservation.id;

  update credit_accounts
  set balance_cents = v_balance, updated_at = now()
  where id = v_reservation.credit_account_id;

  insert into credit_ledger_transactions (
    user_id, credit_account_id, type, amount_cents, balance_after_cents,
    reference_type, reference_id, description
  ) values (
    v_reservation.user_id, v_reservation.credit_account_id, 'release',
    v_reservation.amount_cents, v_balance,
    v_reservation.reference_type, v_reservation.reference_id,
    'Reservation released'
  );

  return query select true, v_balance, null::text;
end;
$$;

-- Only the service role may execute the ledger mutators.
revoke all on function public.grant_credits_atomic(uuid, bigint, text, text, text, text) from public, anon, authenticated;
revoke all on function public.reserve_credits_atomic(uuid, bigint, text, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.settle_reservation_atomic(uuid, uuid) from public, anon, authenticated;
revoke all on function public.release_reservation_atomic(uuid, uuid) from public, anon, authenticated;

grant execute on function public.grant_credits_atomic(uuid, bigint, text, text, text, text) to service_role;
grant execute on function public.reserve_credits_atomic(uuid, bigint, text, text, text, integer, text) to service_role;
grant execute on function public.settle_reservation_atomic(uuid, uuid) to service_role;
grant execute on function public.release_reservation_atomic(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Full refund / reversal of a verified one-time credit purchase
-- ---------------------------------------------------------------------------

create or replace function public.refund_credit_purchase_atomic(
  p_provider_reference text,
  p_idempotency_key text,
  p_description text default null
)
returns table (ok boolean, balance_cents bigint, applied boolean, error_code text)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_intent credit_purchase_intents%rowtype;
  v_account_id uuid;
  v_balance bigint;
  v_quantity bigint;
begin
  if p_provider_reference is null or length(p_provider_reference) = 0 then
    return query select false, 0::bigint, false, 'INVALID_REFERENCE';
    return;
  end if;

  select * into v_intent
  from credit_purchase_intents
  where provider_reference = p_provider_reference
  for update;

  if not found then
    return query select false, 0::bigint, false, 'CREDIT_PURCHASE_NOT_FOUND';
    return;
  end if;
  if v_intent.status = 'refunded' then
    return query select true, 0::bigint, false, null::text;
    return;
  end if;
  if v_intent.status <> 'paid' then
    return query select false, 0::bigint, false, 'CREDIT_PURCHASE_NOT_PAID';
    return;
  end if;

  if p_idempotency_key is not null and exists (
    select 1 from credit_ledger_transactions where idempotency_key = p_idempotency_key
  ) then
    select a.balance_cents into v_balance from credit_accounts a where a.user_id = v_intent.user_id;
    return query select true, coalesce(v_balance, 0), false, null::text;
    return;
  end if;

  v_quantity := coalesce(v_intent.credits_granted_cents, v_intent.credit_quantity);
  if v_quantity is null or v_quantity <= 0 then
    return query select false, 0::bigint, false, 'CREDIT_QUANTITY_MISSING';
    return;
  end if;

  select a.id, a.balance_cents into v_account_id, v_balance
  from credit_accounts a
  where a.user_id = v_intent.user_id
  for update;

  if v_account_id is null then
    return query select false, 0::bigint, false, 'CREDIT_ACCOUNT_NOT_FOUND';
    return;
  end if;

  -- Never allow a refund to drive the balance negative. A customer who has
  -- already spent purchased credits requires manual reconciliation.
  if v_balance < v_quantity then
    return query select false, v_balance, false, 'INSUFFICIENT_CREDIT_BALANCE_FOR_REFUND';
    return;
  end if;

  v_balance := v_balance - v_quantity;

  update credit_accounts
  set balance_cents = v_balance, updated_at = now()
  where id = v_account_id;

  insert into credit_ledger_transactions (
    user_id, credit_account_id, type, amount_cents, balance_after_cents,
    idempotency_key, reference_type, reference_id, description
  ) values (
    v_intent.user_id, v_account_id, 'adjustment', -v_quantity, v_balance,
    p_idempotency_key, 'credit_purchase_refund', v_intent.id::text,
    coalesce(p_description, 'Credit purchase refunded')
  );

  update credit_purchase_intents
  set status = 'refunded'
  where id = v_intent.id;

  return query select true, v_balance, true, null::text;
end;
$$;

revoke all on function public.refund_credit_purchase_atomic(text, text, text) from public, anon, authenticated;
grant execute on function public.refund_credit_purchase_atomic(text, text, text) to service_role;
