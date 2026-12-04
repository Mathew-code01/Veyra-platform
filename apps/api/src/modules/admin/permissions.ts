/**
 * Server-side admin role and permission model.
 *
 * Roles are stored in public.admin_roles. Permissions are derived in code so
 * the API never trusts a client-supplied permission or role. The `owner` role
 * is a strict superset of every other role and is only granted by server-side
 * owner provisioning or the audited ownership-transfer flow.
 */

export type AdminRole = 'owner' | 'admin' | 'support' | 'auditor' | 'billing';

export const ADMIN_ROLES: readonly AdminRole[] = [
  'owner',
  'admin',
  'support',
  'auditor',
  'billing',
] as const;

/** Roles that may be granted through the generic role-assignment endpoint. */
export const ASSIGNABLE_ROLES: readonly Exclude<AdminRole, 'owner'>[] = [
  'admin',
  'support',
  'auditor',
  'billing',
] as const;

export type Permission =
  | 'users.read'
  | 'users.manage'
  | 'roles.read'
  | 'roles.manage'
  | 'billing.read'
  | 'billing.manage'
  | 'pricing.read'
  | 'pricing.manage'
  | 'credits.manage'
  | 'payments.read'
  | 'payments.refund'
  | 'audit.read'
  | 'analytics.read'
  | 'config.manage'
  | 'ai.manage'
  | 'ownership.transfer';

export const ALL_PERMISSIONS: readonly Permission[] = [
  'users.read',
  'users.manage',
  'roles.read',
  'roles.manage',
  'billing.read',
  'billing.manage',
  'pricing.read',
  'pricing.manage',
  'credits.manage',
  'payments.read',
  'payments.refund',
  'audit.read',
  'analytics.read',
  'config.manage',
  'ai.manage',
  'ownership.transfer',
] as const;

/** Permissions an owner may delegate. Ownership transfer is never delegable. */
export const GRANTABLE_PERMISSIONS: readonly Permission[] = ALL_PERMISSIONS.filter(
  (permission) => permission !== 'ownership.transfer',
);

const GRANTABLE_SET = new Set<string>(GRANTABLE_PERMISSIONS);

export function isGrantablePermission(value: string): value is Permission {
  return GRANTABLE_SET.has(value);
}

/**
 * Permission matrix. Owner is intentionally explicit (rather than a runtime
 * "all permissions" shortcut) so the matrix can be audited and tested.
 */
export const ROLE_PERMISSIONS: Record<AdminRole, readonly Permission[]> = {
  owner: ALL_PERMISSIONS,
  admin: [
    'users.read',
    'users.manage',
    'roles.read',
    'roles.manage',
    'billing.read',
    'billing.manage',
    'pricing.read',
    'pricing.manage',
    'credits.manage',
    'payments.read',
    'audit.read',
    'analytics.read',
    'ai.manage',
  ],
  support: ['users.read', 'roles.read', 'audit.read'],
  auditor: [
    'users.read',
    'billing.read',
    'pricing.read',
    'payments.read',
    'audit.read',
    'analytics.read',
  ],
  billing: [
    'users.read',
    'billing.read',
    'billing.manage',
    'pricing.read',
    'pricing.manage',
    'payments.read',
    'payments.refund',
    'analytics.read',
  ],
};

const ROLE_SET = new Set<string>(ADMIN_ROLES);

export function isAdminRole(value: string): value is AdminRole {
  return ROLE_SET.has(value);
}

export function normalizeRoles(roles: readonly string[]): AdminRole[] {
  return roles.filter(isAdminRole);
}

export function roleHasPermission(role: AdminRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsForRoles(roles: readonly string[]): Set<Permission> {
  const result = new Set<Permission>();
  for (const role of normalizeRoles(roles)) {
    for (const permission of ROLE_PERMISSIONS[role]) {
      result.add(permission);
    }
  }
  return result;
}

export function hasPermission(roles: readonly string[], permission: Permission): boolean {
  return permissionsForRoles(roles).has(permission);
}

/**
 * Whether `actorRoles` may grant `targetRole` through the generic role endpoint.
 *
 * - Nobody may grant `owner` here; ownership changes go through the audited,
 *   re-authenticated transfer flow.
 * - Only an owner may create another `admin`.
 * - Owners and admins may grant support/auditor/billing.
 */
export function canAssignRole(
  actorRoles: readonly string[],
  targetRole: AdminRole,
): boolean {
  const actor = new Set(normalizeRoles(actorRoles));

  if (targetRole === 'owner') return false;
  if (actor.has('owner')) return true;
  if (!actor.has('admin')) return false;

  return targetRole === 'support' || targetRole === 'auditor' || targetRole === 'billing';
}

/**
 * Whether `actorRoles` may revoke `targetRole`.
 *
 * - The owner role can only be changed via ownership transfer.
 * - Only an owner may revoke another admin.
 */
export function canRevokeRole(
  actorRoles: readonly string[],
  targetRole: AdminRole,
): boolean {
  if (targetRole === 'owner') return false;

  const actor = new Set(normalizeRoles(actorRoles));
  if (actor.has('owner')) return true;
  if (!actor.has('admin')) return false;

  return targetRole !== 'admin';
}
