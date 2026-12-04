-- Veyra Platform: Owner role, single-owner invariant, ownership transfer,
-- and profile provisioning.
--
-- Additive and idempotent. This migration does NOT seed any user and does NOT
-- grant any role. Owner provisioning is performed server-side from the
-- OWNER_EMAIL configuration only after the matching Supabase Auth user has a
-- verified email address.
--
-- Rollback: drop the objects created below. Existing admin roles are preserved.

-- ---------------------------------------------------------------------------
-- 1. Allow the `owner` role in admin_roles
-- ---------------------------------------------------------------------------
alter table public.admin_roles
  drop constraint if exists admin_roles_role_check;

alter table public.admin_roles
  add constraint admin_roles_role_check
  check (role in ('owner', 'admin', 'support', 'auditor', 'billing'));

-- ---------------------------------------------------------------------------
-- 2. Enforce a single active owner
-- A partial unique index on the constant role value permits at most one row
-- with role = 'owner' and is_active = true.
-- ---------------------------------------------------------------------------
create unique index if not exists idx_admin_roles_single_active_owner
  on public.admin_roles (role)
  where role = 'owner' and is_active = true;

-- ---------------------------------------------------------------------------
-- 3. Create a profile row for every new auth user
-- Roles reference public.profiles, so a missing profile currently blocks role
-- assignment (and was the reason existing auth users had no profile).
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name, locale, status)
  values (
    new.id,
    coalesce(new.email, ''),
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    coalesce(nullif(new.raw_user_meta_data ->> 'locale', ''), 'en'),
    'active'
  )
  on conflict (id) do update
    set email = excluded.email,
        updated_at = now()
    where public.profiles.email is distinct from excluded.email;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- Backfill profiles for auth users created before the trigger existed.
-- This is additive and never deletes or overwrites an existing profile.
insert into public.profiles (id, email, display_name, locale, status)
select
  u.id,
  coalesce(u.email, ''),
  nullif(u.raw_user_meta_data ->> 'full_name', ''),
  coalesce(nullif(u.raw_user_meta_data ->> 'locale', ''), 'en'),
  'active'
from auth.users u
left join public.profiles p on p.id = u.id
where p.id is null
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 4. Atomic ownership transfer
-- The API verifies the caller's password and current owner role before calling
-- this function with the service role. The function re-checks the owner role
-- and performs deactivate + activate + audit in one transaction.
-- Direct calls from anon/authenticated roles are revoked.
-- ---------------------------------------------------------------------------
create or replace function public.transfer_ownership(
  p_actor uuid,
  p_target uuid,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_is_owner boolean;
  v_target_profile boolean;
begin
  if p_actor is null or p_target is null then
    raise exception 'actor and target are required' using errcode = '22023';
  end if;

  if p_actor = p_target then
    raise exception 'target must differ from the current owner' using errcode = '22023';
  end if;

  select exists (
    select 1
    from public.admin_roles
    where user_id = p_actor
      and role = 'owner'
      and is_active = true
      and (expires_at is null or expires_at > now())
  ) into v_actor_is_owner;

  if not v_actor_is_owner then
    raise exception 'actor is not the active owner' using errcode = '42501';
  end if;

  select exists (
    select 1 from public.profiles where id = p_target
  ) into v_target_profile;

  if not v_target_profile then
    raise exception 'target profile not found' using errcode = '23503';
  end if;

  -- Clear stale owner rows first so the single-owner index is satisfied.
  update public.admin_roles
     set is_active = false
   where role = 'owner'
     and is_active = true
     and (expires_at is not null and expires_at <= now());

  update public.admin_roles
     set is_active = false
   where role = 'owner'
     and is_active = true
     and user_id = p_actor;

  insert into public.admin_roles (user_id, role, granted_by, granted_at, is_active)
  values (p_target, 'owner', p_actor, now(), true)
  on conflict (user_id, role) do update
    set is_active = true,
        granted_by = excluded.granted_by,
        granted_at = now();

  -- The previous owner is downgraded to admin, not left with no role.
  -- Any other role the user already held is preserved.
  insert into public.admin_roles (user_id, role, granted_by, granted_at, is_active)
  values (p_actor, 'admin', p_actor, now(), true)
  on conflict (user_id, role) do update
    set is_active = true,
        granted_at = now();

  insert into public.admin_audit_events (
    admin_user_id, target_user_id, action, target_type, target_id, metadata
  ) values (
    p_actor,
    p_target,
    'ownership_transferred',
    'role',
    p_target::text,
    jsonb_build_object(
      'reason', p_reason,
      'previous_owner', p_actor::text,
      'new_owner', p_target::text
    )
  );
end;
$$;

revoke all on function public.transfer_ownership(uuid, uuid, text) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.transfer_ownership(uuid, uuid, text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.transfer_ownership(uuid, uuid, text) from authenticated';
  end if;
  -- The API calls this RPC with the service role after re-authentication.
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.transfer_ownership(uuid, uuid, text) to service_role';
  end if;
end;
$$;

-- Trigger functions are invoked by the trigger, not called directly.
revoke all on function public.handle_new_auth_user() from public;

-- ---------------------------------------------------------------------------
-- 5. Per-admin permission grants
-- ---------------------------------------------------------------------------
create table if not exists public.admin_permission_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  permission_code text not null,
  granted_by uuid references public.profiles(id),
  granted_at timestamptz not null default now(),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, permission_code)
);

create index if not exists idx_admin_permission_grants_user
  on public.admin_permission_grants (user_id)
  where is_active = true;

alter table public.admin_permission_grants enable row level security;

-- Users may see their own grants. There is deliberately no client write
-- policy: permissions are changed only by the owner through the API.
create policy admin_permission_grants_own_read on public.admin_permission_grants
  for select to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- 6. Helpful index for role lookups (existing per-column indexes remain)
-- ---------------------------------------------------------------------------
create index if not exists idx_admin_roles_active_lookup
  on public.admin_roles (user_id, role)
  where is_active = true;
