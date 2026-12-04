import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const MIGRATIONS_DIR = join(__dirname, '../../../../supabase/migrations');

describe('Supabase migrations (structural)', () => {
  it('0001_initial_schema.sql exists', () => {
    const path = join(MIGRATIONS_DIR, '0001_initial_schema.sql');
    expect(() => readFileSync(path, 'utf8')).not.toThrow();
    const sql = readFileSync(path, 'utf8');
    expect(sql.length).toBeGreaterThan(0);
  });

  it('0001_initial_schema.sql enables RLS on all user tables', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
    const tables = ['profiles', 'devices', 'device_sessions', 'audit_events'];
    for (const table of tables) {
      expect(sql).toContain(`alter table public.${table} enable row level security`);
    }
  });

  it('0001_initial_schema.sql defines explicit RLS policies per table', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
    // Expect at least one create policy statement per user-owned table
    const policyCount = (sql.match(/create policy .* on public\./g) ?? []).length;
    expect(policyCount).toBeGreaterThanOrEqual(4);
  });

  it('0001_initial_schema.sql does not expose service_role key or hardcoded secrets', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
    // The service_role key must never appear in migration SQL.
    expect(sql).not.toMatch(/service.?role/gi);
    // No hardcoded secret values (assignments of quoted strings named like secrets).
    expect(sql).not.toMatch(/secret\s*=\s*'/gi);
    expect(sql).not.toMatch(/password\s*=\s*'/gi);
    // Comments may mention the word "secret" generically; that is not a leak.
  });

  it('0001_initial_schema.sql derives identity from auth.uid(), not client input', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
    // Policies should use auth.uid()
    expect(sql).toMatch(/auth\.uid\(\)/);
    // No policy should reference a client-supplied column like 'client_user_id'
    expect(sql).not.toMatch(/client_user_id/);
  });

  it('0001_initial_schema.sql defines primary keys on all tables', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
    const tables = ['profiles', 'devices', 'device_sessions', 'audit_events'];
    for (const table of tables) {
      expect(sql).toContain(`public.${table} (`);
    }
    // Each create table should have a primary key
    const pks = (sql.match(/primary key/g) ?? []).length;
    expect(pks).toBeGreaterThanOrEqual(4);
  });

  it('0001_initial_schema.sql defines updated_at on mutable tables only', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
    const tableBlock = (name: string) => {
      const start = sql.indexOf(`create table public.${name} (`);
      if (start === -1) return '';
      const rest = sql.slice(start);
      const end = rest.indexOf('\n--');
      return end === -1 ? rest : rest.slice(0, end);
    };
    expect(tableBlock('profiles')).toContain('updated_at');
    expect(tableBlock('devices')).toContain('updated_at');
    // Append-only tables intentionally do not track updates.
    expect(tableBlock('device_sessions')).not.toContain('updated_at');
    expect(tableBlock('audit_events')).not.toContain('updated_at');
    // Every table records creation time.
    for (const name of ['profiles', 'devices', 'device_sessions', 'audit_events']) {
      expect(tableBlock(name)).toContain('created_at');
    }
  });

  it('0001_initial_schema.sql defines foreign keys', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
    expect(sql).toContain('references auth.users(id)');
    expect(sql).toContain('references public.profiles(id)');
    expect(sql).toContain('references public.devices(id)');
  });
});

describe('0022 owner role and ownership transfer (structural)', () => {
  const sql = readFileSync(
    join(MIGRATIONS_DIR, '0022_owner_role_and_ownership_transfer.sql'),
    'utf8',
  );

  it('allows the owner role without dropping existing roles', () => {
    expect(sql).toMatch(/role in \('owner', 'admin', 'support', 'auditor', 'billing'\)/);
  });

  it('enforces at most one active owner', () => {
    expect(sql).toMatch(/create unique index if not exists idx_admin_roles_single_active_owner/);
    expect(sql).toMatch(/where role = 'owner' and is_active = true/);
  });

  it('creates profiles for new auth users and backfills existing ones', () => {
    expect(sql).toMatch(/create trigger on_auth_user_created/);
    expect(sql).toMatch(/after insert on auth\.users/);
    expect(sql).toMatch(/insert into public\.profiles/);
    expect(sql).toMatch(/from auth\.users u/);
  });

  it('performs ownership transfer atomically and writes an audit event', () => {
    expect(sql).toMatch(/create or replace function public\.transfer_ownership/);
    expect(sql).toMatch(/ownership_transferred/);
    expect(sql).toMatch(/admin_audit_events/);
  });

  it('downgrades the previous owner to admin during transfer', () => {
    expect(sql).toMatch(/values \(p_actor, 'admin', p_actor, now\(\), true\)/);
    expect(sql).toMatch(/'previous_owner', p_actor::text/);
  });

  it('creates server-only per-admin permission grants with RLS', () => {
    expect(sql).toMatch(/create table if not exists public\.admin_permission_grants/);
    expect(sql).toMatch(/alter table public\.admin_permission_grants enable row level security/);
    expect(sql).toMatch(/create policy admin_permission_grants_own_read on public\.admin_permission_grants/);
    expect(sql).toMatch(/for select to authenticated/);
  });

  it('revokes direct ownership-transfer execution from client roles', () => {
    expect(sql).toMatch(/revoke all on function public\.transfer_ownership\(uuid, uuid, text\) from anon/);
    expect(sql).toMatch(/revoke all on function public\.transfer_ownership\(uuid, uuid, text\) from authenticated/);
  });

  it('does not seed users or grant roles at migration time', () => {
    const beforeFunction = sql.slice(
      0,
      sql.indexOf('create or replace function public.transfer_ownership'),
    );
    expect(beforeFunction).not.toMatch(/insert into public\.admin_roles/i);
    expect(beforeFunction).not.toMatch(/insert into auth\.users/i);
    // No secret material, only an explicit EXECUTE grant to service_role.
    expect(sql).not.toMatch(/service_role_key/i);
    expect(sql).not.toMatch(/service_role\s*=\s*['"]/i);
  });
});
