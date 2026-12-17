import { createHash, randomBytes } from 'node:crypto';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import { createOAuthState } from './oauth-state.js';

export type OAuthProvider = 'google' | 'github';

/**
 * OAuth service for Google and GitHub authentication through Supabase Auth.
 *
 * Supabase owns the provider configuration and callback
 * (`<SUPABASE_URL>/auth/v1/callback`) as well as the PKCE code exchange. The
 * Platform signs its own CSRF state, creates a PKCE verifier/challenge, and
 * sends the browser to Supabase's `/auth/v1/authorize` endpoint. Carrying the
 * signed state on the allowlisted Website callback lets the Website verify its
 * own HttpOnly state cookie and then hand the code + verifier back to the
 * Platform for the PKCE exchange.
 *
 * We do NOT build provider authorization URLs directly: bypassing Supabase's
 * authorize endpoint produces a provider code that Supabase cannot exchange
 * without its own state/PKCE verifier.
 */

function getOAuthConfig(provider: OAuthProvider): {
  clientId: string;
  clientSecret: string;
} | null {
  const env = process.env;

  switch (provider) {
    case 'google':
      if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
      return {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
      };
    case 'github':
      if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return null;
      return {
        clientId: env.GITHUB_CLIENT_ID,
        clientSecret: env.GITHUB_CLIENT_SECRET,
      };
    default:
      return null;
  }
}

function getSupabaseAuthSettings(): { url: string; anonKey: string } | null {
  const url = (process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY ?? '';
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

function normalizeOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Resolve and validate the Website OAuth callback URL against the configured
 * allowlist. Only the Website `/callback` path is accepted.
 */
export function resolveOAuthCallbackUrl(requestedRedirectTo?: string): string | null {
  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => normalizeOrigin(origin.trim()))
    .filter((origin): origin is string => Boolean(origin));

  const candidate = requestedRedirectTo
    ? (() => {
        try {
          return new URL(requestedRedirectTo);
        } catch {
          return null;
        }
      })()
    : (() => {
        const websiteUrl = process.env.WEBSITE_URL;
        if (websiteUrl) {
          try {
            const parsed = new URL(websiteUrl);
            parsed.pathname = '/callback';
            parsed.search = '';
            parsed.hash = '';
            return parsed;
          } catch {
            // fall through to allowed origins
          }
        }
        const firstAllowed = allowedOrigins[0];
        if (!firstAllowed) return null;
        const parsed = new URL(firstAllowed);
        parsed.pathname = '/callback';
        parsed.search = '';
        parsed.hash = '';
        return parsed;
      })();

  if (!candidate) return null;
  if (candidate.protocol !== 'https:' && candidate.protocol !== 'http:') return null;
  if (candidate.username || candidate.password) return null;
  if (candidate.hash) return null;
  if (candidate.pathname !== '/callback') return null;
  if (!allowedOrigins.includes(candidate.origin)) return null;

  candidate.search = '';
  return candidate.toString();
}

/**
 * Get the list of configured OAuth providers.
 */
export function getConfiguredOAuthProviders(): OAuthProvider[] {
  const providers: OAuthProvider[] = [];
  if (!getSupabaseAuthSettings()) return providers;

  if (getOAuthConfig('google')) providers.push('google');
  if (getOAuthConfig('github')) providers.push('github');

  return providers;
}

/**
 * Check if a provider is configured.
 */
export function isOAuthProviderConfigured(provider: OAuthProvider): boolean {
  return Boolean(getSupabaseAuthSettings()) && getOAuthConfig(provider) !== null;
}

/**
 * Generate the Supabase-hosted OAuth authorization URL for a provider.
 * Returns the URL to redirect the user to, the signed CSRF state, and the
 * PKCE verifier that must be kept server-side until the callback.
 */
export function generateOAuthAuthorizationUrl(
  provider: OAuthProvider,
  requestedRedirectTo?: string,
): {
  authorizationUrl: string;
  state: string;
  codeVerifier: string;
} {
  if (!isOAuthProviderConfigured(provider)) {
    throw new Error(`OAuth provider not configured: ${provider}`);
  }

  const supabase = getSupabaseAuthSettings();
  if (!supabase) {
    throw new Error('Supabase Auth is not configured.');
  }

  const callbackUrl = resolveOAuthCallbackUrl(requestedRedirectTo);
  if (!callbackUrl) {
    throw new Error('OAuth redirect URL is not an allowlisted Website callback.');
  }

  const state = createOAuthState(provider);
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

  const redirectTo = new URL(callbackUrl);
  redirectTo.searchParams.set('provider', provider);
  redirectTo.searchParams.set('state', state);

  const authorizeUrl = new URL(`${supabase.url}/auth/v1/authorize`);
  authorizeUrl.searchParams.set('provider', provider);
  authorizeUrl.searchParams.set('redirect_to', redirectTo.toString());
  authorizeUrl.searchParams.set('code_challenge', codeChallenge);
  authorizeUrl.searchParams.set('code_challenge_method', 's256');

  return {
    authorizationUrl: authorizeUrl.toString(),
    state,
    codeVerifier,
  };
}

/**
 * Exchange a Supabase PKCE authorization code for a session.
 * Called after the Website callback returns the Supabase-issued code.
 */
export async function exchangeOAuthCode(
  _adminClient: ReturnType<typeof getSupabaseAdmin>,
  provider: OAuthProvider,
  code: string,
  codeVerifier: string,
): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: {
    id: string;
    email: string;
    emailConfirmed: boolean;
    provider: OAuthProvider;
    isNewUser: boolean;
  };
}> {
  if (!getOAuthConfig(provider)) {
    throw new Error(`OAuth provider not configured: ${provider}`);
  }
  const supabase = getSupabaseAuthSettings();
  if (!supabase) {
    throw new Error('Supabase Auth is not configured.');
  }
  if (!codeVerifier) {
    throw new Error('OAuth PKCE verifier is required.');
  }

  const response = await fetch(`${supabase.url}/auth/v1/token?grant_type=pkce`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: supabase.anonKey,
      Authorization: `Bearer ${supabase.anonKey}`,
    },
    body: JSON.stringify({
      auth_code: code,
      code_verifier: codeVerifier,
    }),
  });

  let payload: Record<string, unknown> = {};
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    payload = {};
  }

  if (!response.ok) {
    const message =
      (typeof payload.error_description === 'string' && payload.error_description) ||
      (typeof payload.msg === 'string' && payload.msg) ||
      (typeof payload.error === 'string' && payload.error) ||
      `OAuth token exchange failed (${response.status}).`;
    throw new Error(message);
  }

  const accessToken = typeof payload.access_token === 'string' ? payload.access_token : '';
  const refreshToken = typeof payload.refresh_token === 'string' ? payload.refresh_token : '';
  const user = (payload.user ?? null) as
    | {
        id?: unknown;
        email?: unknown;
        email_confirmed_at?: unknown;
        created_at?: unknown;
      }
    | null;

  if (!accessToken || !user || typeof user.id !== 'string' || typeof user.email !== 'string') {
    throw new Error('OAuth token exchange returned an incomplete session.');
  }

  const createdAt = typeof user.created_at === 'string' ? new Date(user.created_at) : new Date(0);
  const isNewUser = Number.isFinite(createdAt.getTime())
    ? Date.now() - createdAt.getTime() < 60_000
    : false;

  return {
    accessToken,
    refreshToken,
    expiresIn: typeof payload.expires_in === 'number' ? payload.expires_in : 0,
    user: {
      id: user.id,
      email: user.email,
      emailConfirmed: Boolean(user.email_confirmed_at),
      provider,
      isNewUser,
    },
  };
}

/**
 * Create or update a profile record for an OAuth user.
 * Server-side only.
 */
export async function ensureProfileForOAuthUser(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
  email: string,
) {
  const { data: existing } = await adminClient
    .from('profiles')
    .select('id')
    .eq('id', userId)
    .single();

  if (existing?.id) return existing.id;

  const { data, error } = await adminClient
    .from('profiles')
    .insert({
      id: userId,
      email,
      display_name: null,
      locale: 'en',
      status: 'active',
    })
    .select('id')
    .single();

  if (error) throw error;
  return data.id;
}
