import type { SupabaseClient } from '@supabase/supabase-js';
import { hasPermission, isGrantablePermission, type Permission } from './permissions.js';
import { hasExactRole, listActiveRoles } from '../account/account.service.js';

/**
 * Per-admin permission grants.
 *
 * The role matrix in permissions.ts defines the baseline. An owner may grant
 * additional permissions to an admin through this service. Grants are stored
 * server-side and cannot be written by a client (RLS has no client write
 * policy). Ownership transfer is never grantable.
 */

export async function listPermissionGrants(
  adminClient: SupabaseClient,
  userId: string,
): Promise<Permission[]> {
  const { data, error } = await adminClient
    .from('admin_permission_grants')
    .select('permission_code, is_active, granted_at')
    .eq('user_id', userId)
    .eq('is_active', true);

  if (error) throw error;

  return (data ?? [])
    .map((row) => row.permission_code)
    .filter(isGrantablePermission);
}

/**
 * Replace the explicit permission grants for an admin.
 * Only the current owner may call this, and only for a user with an active
 * admin role. Invalid permission codes are rejected before any write.
 */
export async function replacePermissionGrants(
  adminClient: SupabaseClient,
  actorId: string,
  targetId: string,
  requested: readonly string[],
  reason?: string,
): Promise<{ granted: Permission[]; invalid: string[] }> {
  const actorIsOwner = await hasExactRole(adminClient, actorId, 'owner');
  if (!actorIsOwner) {
    throw new Error('Only the owner may manage permissions');
  }

  if (!(await hasExactRole(adminClient, targetId, 'admin'))) {
    throw new Error('Permissions may only be granted to an active admin');
  }

  const invalid = requested.filter((value) => !isGrantablePermission(value));
  if (invalid.length > 0) {
    throw new Error(`Invalid permission codes: ${invalid.join(', ')}`);
  }

  const permissions = Array.from(new Set(requested as Permission[]));

  // Revoke previous grants, then apply the new set. Both steps are performed
  // by the service role; the audit event is written after a successful update.
  const { error: revokeError } = await adminClient
    .from('admin_permission_grants')
    .update({ is_active: false })
    .eq('user_id', targetId)
    .eq('is_active', true);

  if (revokeError) throw revokeError;

  for (const permission of permissions) {
    const { error } = await adminClient.from('admin_permission_grants').upsert(
      {
        user_id: targetId,
        permission_code: permission,
        granted_by: actorId,
        granted_at: new Date().toISOString(),
        is_active: true,
      },
      { onConflict: 'user_id,permission_code' },
    );

    if (error) throw error;
  }

  const { error: auditError } = await adminClient.from('admin_audit_events').insert({
    admin_user_id: actorId,
    target_user_id: targetId,
    action: 'permissions_updated',
    target_type: 'permissions',
    target_id: targetId,
    metadata: { permissions, reason: reason ?? null },
  });

  if (auditError) {
    throw new Error(`Permissions updated but the audit event failed: ${auditError.message}`);
  }

  return { granted: permissions, invalid: [] };
}

/**
 * Effective permission check: owner role, role matrix, then explicit grants.
 */
export async function userHasPermission(
  adminClient: SupabaseClient,
  userId: string,
  permission: Permission,
): Promise<boolean> {
  if (await hasExactRole(adminClient, userId, 'owner')) return true;

  const roles = await listActiveRoles(adminClient, userId);
  if (hasPermission(roles, permission)) return true;

  const { data } = await adminClient
    .from('admin_permission_grants')
    .select('id')
    .eq('user_id', userId)
    .eq('permission_code', permission)
    .eq('is_active', true)
    .maybeSingle();

  return Boolean(data?.id);
}
