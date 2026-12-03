import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Idempotent, config-driven owner provisioning.
 *
 * Security properties:
 * - The owner email comes from server configuration (`OWNER_EMAIL`), never from
 *   a request body or registration form.
 * - The matching Supabase Auth user must exist and have a verified email.
 * - A profile row is required because `admin_roles.user_id` references
 *   `public.profiles`.
 * - At most one active owner is permitted. If a different owner already exists,
 *   provisioning refuses and requires the audited transfer flow.
 * - The operation is safe to run on every boot: an existing owner is left
 *   untouched and no duplicate role row is created.
 *
 * This function never invents a user. If the configured email is not
 * registered, it reports `user_not_found` and grants nothing.
 */

export type OwnerProvisionStatus =
  | 'not_configured'
  | 'already_provisioned'
  | 'provisioned'
  | 'user_not_found'
  | 'email_unverified'
  | 'owner_conflict'
  | 'error';

export interface OwnerProvisionResult {
  status: OwnerProvisionStatus;
  userId?: string;
  email?: string;
  message?: string;
}

export interface OwnerProvisionOptions {
  ownerEmail?: string | null;
  now?: Date;
}

interface AuthUserSummary {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
}

const MAX_USER_PAGES = 50;
const USERS_PER_PAGE = 200;

async function findAuthUserByEmail(
  adminClient: SupabaseClient,
  email: string,
): Promise<{ user: AuthUserSummary | null; error: string | null }> {
  for (let page = 1; page <= MAX_USER_PAGES; page += 1) {
    const { data, error } = await adminClient.auth.admin.listUsers({
      page,
      perPage: USERS_PER_PAGE,
    });

    if (error) {
      return { user: null, error: error.message };
    }

    const users = (data?.users ?? []) as AuthUserSummary[];
    const match = users.find(
      (candidate) => (candidate.email ?? '').toLowerCase() === email,
    );

    if (match) {
      return { user: match, error: null };
    }

    if (users.length < USERS_PER_PAGE) {
      break;
    }
  }

  return { user: null, error: null };
}

function isVerified(user: AuthUserSummary): boolean {
  return Boolean(user.email_confirmed_at || user.confirmed_at);
}

function isActiveOwnerRow(row: { expires_at?: string | null }, now: Date): boolean {
  if (!row.expires_at) return true;
  return new Date(row.expires_at).getTime() > now.getTime();
}

export async function provisionOwnerFromConfig(
  adminClient: SupabaseClient,
  options: OwnerProvisionOptions = {},
): Promise<OwnerProvisionResult> {
  const email = (options.ownerEmail ?? '').trim().toLowerCase();
  const now = options.now ?? new Date();

  if (!email) {
    return { status: 'not_configured' };
  }

  // 1. Resolve the configured email to a real Supabase Auth user.
  const { user, error: lookupError } = await findAuthUserByEmail(adminClient, email);

  if (lookupError) {
    return { status: 'error', email, message: `Auth user lookup failed: ${lookupError}` };
  }

  if (!user) {
    return {
      status: 'user_not_found',
      email,
      message: 'The configured owner email is not registered. No role was granted.',
    };
  }

  // 2. Refuse to grant owner to an unverified email.
  if (!isVerified(user)) {
    return {
      status: 'email_unverified',
      userId: user.id,
      email,
      message:
        'The configured owner email is registered but not verified. ' +
        'Verify the email in Supabase Auth before owner provisioning can run.',
    };
  }

  // 3. Ensure a profile row exists (roles reference public.profiles).
  const { data: profile, error: profileError } = await adminClient
    .from('profiles')
    .select('id, status')
    .eq('id', user.id)
    .maybeSingle();

  if (profileError) {
    return {
      status: 'error',
      userId: user.id,
      email,
      message: `Profile lookup failed: ${profileError.message}`,
    };
  }

  if (!profile) {
    const { error: insertError } = await adminClient.from('profiles').insert({
      id: user.id,
      email,
      display_name: null,
      locale: 'en',
      status: 'active',
    });

    if (insertError) {
      return {
        status: 'error',
        userId: user.id,
        email,
        message: `Profile creation failed: ${insertError.message}`,
      };
    }
  } else if (profile.status === 'deleted') {
    return {
      status: 'error',
      userId: user.id,
      email,
      message: 'The configured owner profile is marked deleted. Refusing to reactivate it.',
    };
  }

  // 4. Inspect existing owner rows and clear expired ones.
  const { data: ownerRows, error: ownerError } = await adminClient
    .from('admin_roles')
    .select('id, user_id, expires_at, is_active')
    .eq('role', 'owner')
    .eq('is_active', true);

  if (ownerError) {
    return {
      status: 'error',
      userId: user.id,
      email,
      message: `Owner role lookup failed: ${ownerError.message}`,
    };
  }

  const rows = ownerRows ?? [];
  const activeOwners = rows.filter((row) => isActiveOwnerRow(row, now));
  const expiredOwnerIds = rows
    .filter((row) => !isActiveOwnerRow(row, now))
    .map((row) => row.id);

  if (expiredOwnerIds.length > 0) {
    await adminClient
      .from('admin_roles')
      .update({ is_active: false })
      .in('id', expiredOwnerIds);
  }

  if (activeOwners.some((row) => row.user_id === user.id)) {
    return {
      status: 'already_provisioned',
      userId: user.id,
      email,
    };
  }

  if (activeOwners.length > 0) {
    return {
      status: 'owner_conflict',
      userId: user.id,
      email,
      message:
        'A different active owner already exists. Use the audited ownership ' +
        'transfer flow instead of provisioning a second owner.',
    };
  }

  // 5. Grant the single owner role. The partial unique index is the final guard.
  const { error: grantError } = await adminClient.from('admin_roles').upsert(
    {
      user_id: user.id,
      role: 'owner',
      granted_by: null,
      granted_at: now.toISOString(),
      is_active: true,
    },
    { onConflict: 'user_id,role' },
  );

  if (grantError) {
    if (grantError.code === '23505') {
      return {
        status: 'owner_conflict',
        userId: user.id,
        email,
        message: 'A different active owner already exists.',
      };
    }

    if (grantError.code === '23514') {
      return {
        status: 'error',
        userId: user.id,
        email,
        message:
          'The database does not allow the owner role yet. Apply migration ' +
          '0022_owner_role_and_ownership_transfer.sql before provisioning.',
      };
    }

    return {
      status: 'error',
      userId: user.id,
      email,
      message: `Owner role grant failed: ${grantError.message}`,
    };
  }

  // 6. Audit. A failed audit insert must not silently undo a valid grant, but it
  // is reported so the caller can investigate.
  const { error: auditError } = await adminClient
    .from('admin_audit_events')
    .insert({
      admin_user_id: user.id,
      target_user_id: user.id,
      action: 'owner_provisioned',
      target_type: 'role',
      target_id: user.id,
      metadata: {
        source: 'OWNER_EMAIL',
        email,
      },
    });

  if (auditError) {
    return {
      status: 'provisioned',
      userId: user.id,
      email,
      message: `Owner granted, but the audit event failed: ${auditError.message}`,
    };
  }

  return {
    status: 'provisioned',
    userId: user.id,
    email,
  };
}
