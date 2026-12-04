import { describe, it, expect } from 'vitest';
import {
  ADMIN_ROLES,
  ALL_PERMISSIONS,
  ROLE_PERMISSIONS,
  canAssignRole,
  canRevokeRole,
  hasPermission,
  isGrantablePermission,
  permissionsForRoles,
  roleHasPermission,
  GRANTABLE_PERMISSIONS,
} from '../../src/modules/admin/permissions.js';

describe('admin permission model', () => {
  it('defines every role and permission explicitly', () => {
    expect(ADMIN_ROLES).toEqual(['owner', 'admin', 'support', 'auditor', 'billing']);
    for (const role of ADMIN_ROLES) {
      expect(ROLE_PERMISSIONS[role].length).toBeGreaterThan(0);
    }
  });

  it('makes owner a strict superset of every other role', () => {
    expect(new Set(ROLE_PERMISSIONS.owner)).toEqual(new Set(ALL_PERMISSIONS));

    for (const role of ADMIN_ROLES) {
      for (const permission of ROLE_PERMISSIONS[role]) {
        expect(roleHasPermission('owner', permission)).toBe(true);
      }
    }
  });

  it('does not grant ownership transfer to non-owner roles', () => {
    for (const role of ADMIN_ROLES.filter((value) => value !== 'owner')) {
      expect(roleHasPermission(role, 'ownership.transfer')).toBe(false);
    }
  });

  it('never allows ownership transfer to be delegated to another admin', () => {
    expect(GRANTABLE_PERMISSIONS).not.toContain('ownership.transfer');
    expect(isGrantablePermission('ownership.transfer')).toBe(false);
    expect(isGrantablePermission('users.read')).toBe(true);
    expect(isGrantablePermission('made.up.permission')).toBe(false);
  });

  it('only lets an owner grant another admin', () => {
    expect(canAssignRole(['owner'], 'admin')).toBe(true);
    expect(canAssignRole(['admin'], 'admin')).toBe(false);
    expect(canAssignRole(['admin'], 'support')).toBe(true);
    expect(canAssignRole(['support'], 'auditor')).toBe(false);
    expect(canAssignRole(['billing'], 'support')).toBe(false);
  });

  it('never allows the owner role to be assigned or revoked through the generic path', () => {
    expect(canAssignRole(['owner'], 'owner')).toBe(false);
    expect(canRevokeRole(['owner'], 'owner')).toBe(false);
  });

  it('only lets an owner revoke another admin', () => {
    expect(canRevokeRole(['owner'], 'admin')).toBe(true);
    expect(canRevokeRole(['admin'], 'admin')).toBe(false);
    expect(canRevokeRole(['admin'], 'billing')).toBe(true);
  });

  it('combines permissions from multiple roles without duplicates', () => {
    const permissions = permissionsForRoles(['support', 'billing', 'support']);
    expect(permissions.has('users.read')).toBe(true);
    expect(permissions.has('pricing.manage')).toBe(true);
    expect(permissions.has('ownership.transfer')).toBe(false);
  });

  it('ignores unknown role strings', () => {
    expect(hasPermission(['admin', 'superuser'], 'users.manage')).toBe(true);
    expect(hasPermission(['superuser'], 'users.manage')).toBe(false);
  });
});
