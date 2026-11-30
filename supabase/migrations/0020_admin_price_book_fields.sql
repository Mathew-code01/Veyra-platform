-- Veyra Platform: admin price book publication fields.
-- Unapplied; no production changes. Keep commercial values server-owned.

alter table public.credit_price_books
  add column if not exists name text not null default 'Credit package pricing';

alter table public.credit_price_books
  add column if not exists effective_at timestamptz;

alter table public.credit_price_books
  add column if not exists expires_at timestamptz;

create index if not exists idx_credit_price_books_effective
  on public.credit_price_books(effective_at, expires_at);

-- Optional manual regional override vs automatic conversion. A manual price
-- always wins; conversion is display-only unless payment currency is supported.
alter table public.plan_prices
  add column if not exists manual_regional_override boolean not null default true;

alter table public.plan_prices
  add column if not exists automatic_conversion boolean not null default false;
