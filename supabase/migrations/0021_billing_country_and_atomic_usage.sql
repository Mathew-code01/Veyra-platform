-- Veyra Platform: persisted billing country and atomic usage metering.
-- Unapplied. No production prices or commercial values are seeded here.

-- ---------------------------------------------------------------------------
-- Persisted customer billing country (explicit selection only)
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists billing_country text
  check (billing_country is null or billing_country ~ '^[A-Z]{2}$');

create index if not exists idx_profiles_billing_country
  on public.profiles(billing_country)
  where billing_country is not null;

-- ---------------------------------------------------------------------------
-- Atomic subscription usage increment with server-side allowance enforcement.
-- Uses a row lock so concurrent cloud requests cannot overspend the allowance.
-- ---------------------------------------------------------------------------
create or replace function public.increment_subscription_usage(
  p_user_id uuid,
  p_subscription_id uuid,
  p_allowance_seconds integer,
  p_model_multiplier_bps integer default 10000,
  p_session_seconds integer default 1
)
returns table (
  used_seconds bigint,
  remaining_seconds bigint,
  sessions_count integer
)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_status text;
  v_allowance_seconds bigint;
  v_multiplier integer;
  v_billed_seconds bigint;
  v_current bigint;
  v_sessions integer;
begin
  if p_allowance_seconds is null or p_allowance_seconds <= 0 then
    raise exception 'PLAN_USAGE_NOT_CONFIGURED';
  end if;
  if p_model_multiplier_bps is null or p_model_multiplier_bps <= 0 then
    v_multiplier := 10000;
  else
    v_multiplier := p_model_multiplier_bps;
  end if;
  if p_session_seconds is null or p_session_seconds <= 0 then
    raise exception 'INVALID_SESSION_SECONDS';
  end if;

  -- Lock the subscription row for the duration of the increment.
  select s.current_period_start, s.current_period_end, s.status
    into v_period_start, v_period_end, v_status
  from public.subscriptions s
  where s.id = p_subscription_id
    and s.user_id = p_user_id
  for update;

  if not found then
    raise exception 'SUBSCRIPTION_NOT_OWNED_BY_USER';
  end if;
  if v_status not in ('active', 'trialing', 'grace_period') or v_period_end <= now() then
    raise exception 'SUBSCRIPTION_NOT_ACTIVE';
  end if;

  -- Round up; never undercharge allowance.
  v_billed_seconds := ceil((p_session_seconds::numeric * v_multiplier::numeric) / 10000.0)::bigint;

  insert into public.subscription_usage (
    user_id, subscription_id, period_start, period_end, used_seconds, sessions_count
  )
  values (p_user_id, p_subscription_id, v_period_start, v_period_end, v_billed_seconds, 1)
  on conflict (user_id, subscription_id, period_start) do update
    set used_seconds = public.subscription_usage.used_seconds + excluded.used_seconds,
        sessions_count = public.subscription_usage.sessions_count + 1,
        period_end = excluded.period_end,
        updated_at = now();

  select used_seconds, sessions_count
    into v_current, v_sessions
  from public.subscription_usage
  where user_id = p_user_id
    and subscription_id = p_subscription_id
    and period_start = v_period_start;

  -- Enforce the allowance after incrementing; roll back if it was exceeded.
  if v_current > v_allowance_seconds then
    raise exception 'USAGE_ALLOWANCE_EXCEEDED';
  end if;

  return query
    select v_current,
           greatest(0, v_allowance_seconds - v_current),
           v_sessions;
end;
$$;

revoke all on function public.increment_subscription_usage(uuid, uuid, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.increment_subscription_usage(uuid, uuid, integer, integer, integer) to service_role;
