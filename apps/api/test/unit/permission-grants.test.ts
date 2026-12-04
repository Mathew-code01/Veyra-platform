import { describe, it, expect } from 'vitest';
import {
  listPermissionGrants,
  replacePermissionGrants,
  userHasPermission,
} from '../../src/modules/admin/permission-grants.service.js';

interface FakeOptions {
  actorIsOwner?: boolean;
  targetIsAdmin?: boolean;
  grants?: Array<{ permission_code: string; is_active: boolean }>;
  targetGrant?: { id: string } | null;
}

function makeClient(options: FakeOptions) {
  const calls: Array<{ table: string; method: string; payload?: unknown }> = [];

  const from = (table: string) => {
    const eqs: Array<[string, unknown]> = [];
    let isSelect = false;

    const q: any = {
      select: () => {
        isSelect = true;
        return q;
      },
      eq: (column: string, value: unknown) => {
        eqs.push([column, value]);
        return q;
      },
      update: (payload: unknown) => {
        calls.push({ table, method: 'update', payload });
        return q;
      },
      upsert: async (payload: unknown) => {
        calls.push({ table, method: 'upsert', payload });
        return { data: null, error: null };
      },
      insert: async (payload: unknown) => {
        calls.push({ table, method: 'insert', payload });
        return { data: null, error: null };
      },
      maybeSingle: async () => {
        if (table === 'admin_roles') {
          const role = eqs.find(([column]) => column === 'role')?.[1];
          const present = role === 'owner' ? options.actorIsOwner : options.targetIsAdmin;
          return { data: present ? { id: 'role-row' } : null, error: null };
        }
        if (table === 'admin_permission_grants') {
          return { data: options.targetGrant ?? null, error: null };
        }
        return { data: null, error: null };
      },
      single: async () => {
        if (table === 'admin_roles') {
          const role = eqs.find(([column]) => column === 'role')?.[1];
          const present = role === 'owner' ? options.actorIsOwner : options.targetIsAdmin;
          return present
            ? { data: { id: 'role-row' }, error: null }
            : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
        }
        return { data: null, error: { code: 'PGRST116', message: 'no rows' } };
      },
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        if (table === 'admin_permission_grants' && isSelect) {
          return Promise.resolve({ data: options.grants ?? [], error: null }).then(resolve, reject);
        }
        if (table === 'admin_roles') {
          const roles = options.targetIsAdmin
            ? [{ role: 'admin', expires_at: null, is_active: true }]
            : [];
          return Promise.resolve({ data: roles, error: null }).then(resolve, reject);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve, reject);
      },
    };

    return q;
  };

  return { from, calls };
}

describe('per-admin permission grants', () => {
  it('lists only valid, active permission codes', async () => {
    const client = makeClient({
      grants: [
        { permission_code: 'users.read', is_active: true },
        { permission_code: 'made.up.permission', is_active: true },
      ],
    });

    const grants = await listPermissionGrants(client as never, 'user-admin');
    expect(grants).toEqual(['users.read']);
  });

  it('rejects a non-owner before any write', async () => {
    const client = makeClient({ actorIsOwner: false, targetIsAdmin: true });

    await expect(
      replacePermissionGrants(client as never, 'actor', 'target', ['users.read']),
    ).rejects.toThrow('Only the owner');
    expect(client.calls).toHaveLength(0);
  });

  it('rejects granting to a user without an active admin role', async () => {
    const client = makeClient({ actorIsOwner: true, targetIsAdmin: false });

    await expect(
      replacePermissionGrants(client as never, 'actor', 'target', ['users.read']),
    ).rejects.toThrow('active admin');
    expect(client.calls).toHaveLength(0);
  });

  it('rejects invalid permission codes before any write', async () => {
    const client = makeClient({ actorIsOwner: true, targetIsAdmin: true });

    await expect(
      replacePermissionGrants(client as never, 'actor', 'target', [
        'users.read',
        'ownership.transfer',
      ]),
    ).rejects.toThrow('Invalid permission codes');
    expect(client.calls).toHaveLength(0);
  });

  it('replaces grants, audits the change and deactivates stale grants', async () => {
    const client = makeClient({ actorIsOwner: true, targetIsAdmin: true });

    const result = await replacePermissionGrants(
      client as never,
      'actor',
      'target',
      ['users.read', 'billing.manage', 'users.read'],
      'billing support',
    );

    expect(result.granted).toEqual(['users.read', 'billing.manage']);
    expect(client.calls.some((call) => call.table === 'admin_permission_grants' && call.method === 'update')).toBe(true);
    expect(
      client.calls.filter((call) => call.table === 'admin_permission_grants' && call.method === 'upsert'),
    ).toHaveLength(2);
    expect(client.calls.some((call) => call.table === 'admin_audit_events')).toBe(true);
  });

  it('checks owner role, role matrix and explicit grants in order', async () => {
    const ownerClient = makeClient({ actorIsOwner: true });
    expect(await userHasPermission(ownerClient as never, 'owner-id', 'ownership.transfer')).toBe(true);

    const roleClient = makeClient({ targetIsAdmin: true });
    expect(await userHasPermission(roleClient as never, 'admin-id', 'users.manage')).toBe(true);
    expect(await userHasPermission(roleClient as never, 'admin-id', 'ownership.transfer')).toBe(false);

    const grantClient = makeClient({
      targetGrant: { id: 'grant-1' },
    });
    expect(await userHasPermission(grantClient as never, 'user-id', 'billing.manage')).toBe(true);
  });
});
