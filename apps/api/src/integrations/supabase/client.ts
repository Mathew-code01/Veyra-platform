import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getEnv } from '../../config/env.js';

/**
 * Scoped Supabase client factory.
 *
 * Two client tiers are provided:
 *
 * 1. Server admin client (service_role key) -- trusted server code ONLY.
 *    Never exposed to browser, website client bundle, desktop renderer, or SDK.
 *    Used for privileged operations (admin, webhooks, migrations) where
 *    application authorization is enforced in service code.
 *
 * 2. User-scoped client (anon key + user's Supabase JWT) -- for user-scoped
 *   database operations. RLS policies apply; identity derived from the verified
 *   JWT subject (auth.uid()), never from a client-supplied user id.
 *
 * The service_role secret is never returned to callers and never logged.
 */

let adminClient: SupabaseClient | null = null;

/**
 * Get the server admin Supabase client (service_role).
 *
 * Call only from trusted server-side code. Requires SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY to be set; throws a clear error otherwise.
 */
export function getSupabaseAdmin(): SupabaseClient {
  if (adminClient) return adminClient;

  const env = getEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      '[veyra-platform] Supabase admin client requires SUPABASE_URL and ' +
        'SUPABASE_SERVICE_ROLE_KEY. Set these in .env (server-only) before ' +
        'using privileged database operations. Never commit .env.',
    );
  }

  adminClient = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return adminClient;
}

/**
 * Create a fresh ephemeral Supabase Auth client.
 *
 * GoTrue session methods (signUp, signInWithPassword, refreshSession,
 * resetPasswordForEmail) mutate the in-memory session on the client they are
 * called on. Using the shared admin client for those operations would replace
 * its service-role Authorization header with the end user's JWT, after which
 * subsequent "admin" database queries run as that user and fail RLS checks.
 * Keep auth mutations isolated from the shared database admin client.
 */
export function createSupabaseAuthClient(): SupabaseClient {
  const env = getEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      '[veyra-platform] Supabase auth client requires SUPABASE_URL and ' +
        'SUPABASE_SERVICE_ROLE_KEY. Set these server-side before using auth operations.',
    );
  }

  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

let userClients = new Map<string, SupabaseClient>();

/**
 * Get a user-scoped Supabase client (anon key) bound to a user's JWT.
 *
 * The JWT is passed per-call (not stored long-term), so the client is scoped
 * to the authenticated user's session. RLS enforces ownership. Requires
 * SUPABASE_URL and SUPABASE_ANON_KEY.
 */
export function getSupabaseUser(accessToken: string): SupabaseClient {
  const env = getEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    throw new Error(
      '[veyra-platform] Supabase user client requires SUPABASE_URL and ' +
        'SUPABASE_ANON_KEY. Set these in .env before making user-scoped ' +
        'database operations.',
    );
  }

  const cached = userClients.get(accessToken);
  if (cached) return cached;

  // Bound the cache: access tokens must not accumulate indefinitely in a
  // long-running Render process.
  const MAX_CACHED_USER_CLIENTS = 500;
  if (userClients.size >= MAX_CACHED_USER_CLIENTS) {
    const oldest = userClients.keys().next().value;
    if (oldest !== undefined) userClients.delete(oldest);
  }

  const client = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  userClients.set(accessToken, client);
  return client;
}

/**
 * Clear cached user clients (test helper / logout).
 */
export function clearUserClients(): void {
  userClients.clear();
}

/**
 * Re-authenticate a user with their password for a sensitive operation.
 *
 * Uses a short-lived anon client with no persisted session. Returns false when
 * credentials are missing, Supabase is not configured, or the password is
 * wrong. Never logs the password.
 */
export async function verifyUserPassword(email: string, password: string): Promise<boolean> {
  const env = getEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !email || !password) {
    return false;
  }

  const client = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { data, error } = await client.auth.signInWithPassword({ email, password });
  return !error && Boolean(data.user);
}

/**
 * Reset all cached clients (test helper).
 */
export function resetSupabaseClients(): void {
  adminClient = null;
  userClients.clear();
}
