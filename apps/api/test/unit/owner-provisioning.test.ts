import { describe, it, expect, vi } from 'vitest';
import { provisionOwnerFromConfig } from '../../src/modules/admin/owner-provisioning.service.js';

const OWNER_EMAIL = 'mathewoloyede100@gmail.com';

interface FakeConfig {
  users?: Array<Record<string, unknown>>;
  usersError?: { message: string } | null;
  profile?: Record<string, unknown> | null;
  profileError?: { message: string } | null;
  profileInsertError?: { message: string; code?: string } | null;
  ownerRows?: Array<Record<string, unknown>>;
  ownerError?: { message: string } | null;
  grantError?: { message: string; code?: string } | null;
  auditError?: { message: string } | null;
}

function makeAdminClient(config: FakeConfig) {
  const calls: Array<{ table: string; method: string; payload?: unknown }> = [];

  const from = (table: string) => {
    let method = 'select';
    let payload: unknown;

    const q: any = {
      select: () => {
        method = 'select';
        calls.push({ table, method });
        return q;
      },
      eq: () => q,
      in: () => q,
      update: (p: unknown) => {
        method = 'update';
        payload = p;
        calls.push({ table, method, payload: p });
        return q;
      },
      insert: async (p: unknown) => {
        calls.push({ table, method: 'insert', payload: p });
        if (table === 'profiles') {
          return { data: null, error: config.profileInsertError ?? null };
        }
        if (table === 'admin_audit_events') {
          return { data: null, error: config.auditError ?? null };
        }
        return { data: null, error: null };
      },
      upsert: async (p: unknown, opts: unknown) => {
        calls.push({ table, method: 'upsert', payload: { row: p, opts } });
        if (table === 'admin_roles') {
          return { data: null, error: config.grantError ?? null };
        }
        return { data: null, error: null };
      },
      maybeSingle: async () => {
        if (table === 'profiles') {
          return { data: config.profile ?? null, error: config.profileError ?? null };
        }
        return { data: null, error: null };
      },
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        if (table === 'admin_roles') {
          return Promise.resolve({
            data: config.ownerRows ?? [],
            error: config.ownerError ?? null,
          }).then(resolve, reject);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve, reject);
      },
    };

    return q;
  };

  return {
    from: vi.fn(from),
    auth: {
      admin: {
        listUsers: vi.fn(async () => ({
          data: { users: config.users ?? [] },
          error: config.usersError ?? null,
        })),
      },
    },
    calls,
  };
}

describe('provisionOwnerFromConfig', () => {
  it('does nothing when OWNER_EMAIL is not configured', async () => {
    const client = makeAdminClient({});

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: '' });

    expect(result.status).toBe('not_configured');
    expect(client.auth.admin.listUsers).not.toHaveBeenCalled();
  });

  it('reports user_not_found and grants nothing when the email is not registered', async () => {
    const client = makeAdminClient({ users: [] });

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: OWNER_EMAIL });

    expect(result.status).toBe('user_not_found');
    expect(client.from).not.toHaveBeenCalledWith('admin_roles');
  });

  it('refuses to grant owner to an unverified email', async () => {
    const client = makeAdminClient({
      users: [{ id: 'user-1', email: OWNER_EMAIL, email_confirmed_at: null }],
    });

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: OWNER_EMAIL });

    expect(result.status).toBe('email_unverified');
    expect(result.userId).toBe('user-1');
    const roleWrites = client.calls.filter(
      (call) => call.table === 'admin_roles' && call.method === 'upsert',
    );
    expect(roleWrites).toHaveLength(0);
  });

  it('creates a missing profile and grants the single owner role', async () => {
    const client = makeAdminClient({
      users: [{ id: 'user-1', email: OWNER_EMAIL, email_confirmed_at: '2026-11-22T10:00:00Z' }],
      profile: null,
      ownerRows: [],
    });

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: OWNER_EMAIL });

    expect(result.status).toBe('provisioned');
    expect(result.userId).toBe('user-1');

    const profileInsert = client.calls.find(
      (call) => call.table === 'profiles' && call.method === 'insert',
    );
    expect(profileInsert?.payload).toMatchObject({ id: 'user-1', email: OWNER_EMAIL });

    const roleGrant = client.calls.find(
      (call) => call.table === 'admin_roles' && call.method === 'upsert',
    );
    expect(roleGrant?.payload).toMatchObject({
      row: { user_id: 'user-1', role: 'owner', is_active: true },
      opts: { onConflict: 'user_id,role' },
    });

    const audit = client.calls.find(
      (call) => call.table === 'admin_audit_events' && call.method === 'insert',
    );
    expect(audit?.payload).toMatchObject({ action: 'owner_provisioned' });
  });

  it('is idempotent when the same user is already the active owner', async () => {
    const client = makeAdminClient({
      users: [{ id: 'user-1', email: OWNER_EMAIL, confirmed_at: '2026-11-22T10:00:00Z' }],
      profile: { id: 'user-1', status: 'active' },
      ownerRows: [{ id: 'role-1', user_id: 'user-1', expires_at: null, is_active: true }],
    });

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: OWNER_EMAIL });

    expect(result.status).toBe('already_provisioned');
    const roleWrites = client.calls.filter(
      (call) => call.table === 'admin_roles' && call.method === 'upsert',
    );
    expect(roleWrites).toHaveLength(0);
  });

  it('refuses to create a second owner', async () => {
    const client = makeAdminClient({
      users: [{ id: 'user-1', email: OWNER_EMAIL, email_confirmed_at: '2026-11-22T10:00:00Z' }],
      profile: { id: 'user-1', status: 'active' },
      ownerRows: [{ id: 'role-2', user_id: 'someone-else', expires_at: null, is_active: true }],
    });

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: OWNER_EMAIL });

    expect(result.status).toBe('owner_conflict');
    const roleWrites = client.calls.filter(
      (call) => call.table === 'admin_roles' && call.method === 'upsert',
    );
    expect(roleWrites).toHaveLength(0);
  });

  it('deactivates an expired owner before granting the new owner', async () => {
    const client = makeAdminClient({
      users: [{ id: 'user-1', email: OWNER_EMAIL, email_confirmed_at: '2026-11-22T10:00:00Z' }],
      profile: { id: 'user-1', status: 'active' },
      ownerRows: [
        {
          id: 'role-expired',
          user_id: 'former-owner',
          expires_at: '2020-01-01T00:00:00Z',
          is_active: true,
        },
      ],
    });

    const result = await provisionOwnerFromConfig(client as any, {
      ownerEmail: OWNER_EMAIL,
      now: new Date('2026-12-03T00:00:00Z'),
    });

    expect(result.status).toBe('provisioned');
    const deactivation = client.calls.find(
      (call) => call.table === 'admin_roles' && call.method === 'update',
    );
    expect(deactivation?.payload).toMatchObject({ is_active: false });
  });

  it('reports a clear error when the owner role is not allowed by the database', async () => {
    const client = makeAdminClient({
      users: [{ id: 'user-1', email: OWNER_EMAIL, email_confirmed_at: '2026-11-22T10:00:00Z' }],
      profile: { id: 'user-1', status: 'active' },
      ownerRows: [],
      grantError: {
        code: '23514',
        message: 'new row violates check constraint "admin_roles_role_check"',
      },
    });

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: OWNER_EMAIL });

    expect(result.status).toBe('error');
    expect(result.message).toContain('0022_owner_role_and_ownership_transfer.sql');
  });

  it('still reports a successful grant when only the audit insert fails', async () => {
    const client = makeAdminClient({
      users: [{ id: 'user-1', email: OWNER_EMAIL, email_confirmed_at: '2026-11-22T10:00:00Z' }],
      profile: { id: 'user-1', status: 'active' },
      ownerRows: [],
      auditError: { message: 'audit unavailable' },
    });

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: OWNER_EMAIL });

    expect(result.status).toBe('provisioned');
    expect(result.message).toContain('audit event failed');
  });

  it('refuses to reactivate a profile marked deleted', async () => {
    const client = makeAdminClient({
      users: [{ id: 'user-1', email: OWNER_EMAIL, email_confirmed_at: '2026-11-22T10:00:00Z' }],
      profile: { id: 'user-1', status: 'deleted' },
    });

    const result = await provisionOwnerFromConfig(client as any, { ownerEmail: OWNER_EMAIL });

    expect(result.status).toBe('error');
    expect(result.message).toContain('deleted');
  });
});
