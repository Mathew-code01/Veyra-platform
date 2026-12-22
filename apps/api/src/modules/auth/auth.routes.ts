import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  RegisterRequestSchema,
  LoginRequestSchema,
  PasswordRecoveryRequestSchema,
  UpdateProfileRequestSchema,
  OAuthInitiateRequestSchema,
  OAuthCallbackRequestSchema,
  AccountLinkRequestSchema,
} from '../../../../../packages/contracts/src/index.ts';
import {
  createSupabaseAuthClient,
  getSupabaseAdmin,
  getSupabaseUser,
} from '../../integrations/supabase/client.js';
import { getEnv } from '../../config/env.js';
import { getPasswordRecoveryRedirectOrigin } from './password-recovery-origin.js';
import { authenticateUser } from './auth.service.js';
import { provisionOwnerFromConfig } from '../admin/owner-provisioning.service.js';
import { verifyOAuthState } from './oauth-state.js';
import {
  generateOAuthAuthorizationUrl,
  exchangeOAuthCode,
  ensureProfileForOAuthUser,
  isOAuthProviderConfigured,
  getConfiguredOAuthProviders,
  resolveOAuthCallbackUrl,
} from './oauth.service.js';
import desktopAuthPlugin from './desktop-auth.routes.js';
import {
  authRateLimiter,
  registerRateLimiter,
  passwordRecoveryRateLimiter,
  oauthRateLimiter,
} from '../../lib/rateLimiter.js';

// Local validation helper using Zod
function validate<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new z.ZodError(result.error.issues);
  }
  return result.data;
}

function configuredOwnerEmail(): string | null {
  try {
    return (getEnv().OWNER_EMAIL ?? '').trim().toLowerCase() || null;
  } catch {
    // Environment has not been loaded (some unit tests); provisioning is skipped.
    return null;
  }
}

/**
 * Provision the configured owner after registration, verification or sign-in.
 *
 * This is idempotent and refuses unverified emails. It never creates an
 * account and never grants a role to any other email. A failure is logged but
 * never breaks the user's auth response.
 */
async function maybeProvisionConfiguredOwner(
  log: { warn: (obj: unknown, message: string) => void },
  requestId: string,
  user: { id: string; email?: string | null; emailConfirmed: boolean },
): Promise<void> {
  const ownerEmail = configuredOwnerEmail();
  if (!ownerEmail) return;
  if ((user.email ?? '').trim().toLowerCase() !== ownerEmail) return;
  if (!user.emailConfirmed) return;

  try {
    const result = await provisionOwnerFromConfig(getSupabaseAdmin(), {
      ownerEmail,
    });

    if (
      result.status !== 'provisioned' &&
      result.status !== 'already_provisioned' &&
      result.status !== 'owner_conflict'
    ) {
      log.warn(
        { requestId, status: result.status, message: result.message, userId: user.id },
        'configured owner provisioning did not grant a role',
      );
    }
  } catch (err) {
    log.warn({ requestId, err, userId: user.id }, 'configured owner provisioning failed');
  }
}

const authPlugin: FastifyPluginAsync = async (fastify) => {
  await fastify.register(desktopAuthPlugin, { prefix: '/desktop' });
  // --- Register ---
  fastify.post(
    '/register',
    { preHandler: registerRateLimiter },
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: z.infer<typeof RegisterRequestSchema>;
      try {
        body = validate(RegisterRequestSchema, request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

      const { email, password } = body;

      try {
        const authClient = createSupabaseAuthClient();
        const allowedOrigins = getEnv().ALLOWED_ORIGINS.split(',');
        const websiteOrigin =
          getPasswordRecoveryRedirectOrigin(request.headers.origin, allowedOrigins) ??
          getPasswordRecoveryRedirectOrigin(process.env.WEBSITE_URL, allowedOrigins);
        const emailRedirectTo = websiteOrigin
          ? `${websiteOrigin}/auth/verify-email`
          : undefined;
        if (!emailRedirectTo) {
          request.log.warn(
            { requestId },
            'registration email redirect origin is not allowlisted; relying on Supabase Site URL',
          );
        }
        const { data, error } = await authClient.auth.signUp({
          email,
          password,
          ...(emailRedirectTo ? { options: { emailRedirectTo } } : {}),
        });

        if (error || !data.user) {
          return reply.status(400).send({
            ok: false,
            requestId,
            error: {
              code: 'REGISTRATION_FAILED',
              message: error?.message ?? 'Registration failed.',
              status: 400,
            },
          });
        }

        // Ensure a profile record exists using service_role (server-side).
        // The DB trigger added in migration 0022 normally creates it; this
        // upsert keeps the path working before the migration is applied and
        // avoids duplicate-key failures. Errors are logged, not swallowed.
        // The shared admin client is used directly so signUp's user session
        // cannot replace its service-role Authorization header.
        const adminClient = getSupabaseAdmin();
        const { error: profileError } = await adminClient.from('profiles').upsert(
          {
            id: data.user.id,
            email: data.user.email ?? email,
            display_name: null,
            locale: 'en',
            status: 'active',
          },
          { onConflict: 'id', ignoreDuplicates: true },
        );

        if (profileError) {
          request.log.error(
            { requestId, userId: data.user.id, err: profileError },
            'profile creation failed after registration',
          );
        }

        await maybeProvisionConfiguredOwner(request.log, requestId, {
          id: data.user.id,
          email: data.user.email ?? email,
          emailConfirmed: !!data.user.email_confirmed_at,
        });

        const response = {
          ok: true,
          requestId,
          accessToken: data.session?.access_token ?? '',
          refreshToken: data.session?.refresh_token ?? '',
          expiresIn: data.session?.expires_in ?? 0,
          user: {
            id: data.user.id,
            email: data.user.email ?? email,
            emailConfirmed: !!data.user.email_confirmed_at,
          },
        };

        return reply.status(201).send(response);
      } catch (err) {
        request.log.error({ requestId, err }, 'registration error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'REGISTRATION_ERROR',
            message: 'An unexpected error occurred during registration.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Login ---
  fastify.post(
    '/login',
    { preHandler: authRateLimiter },
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: z.infer<typeof LoginRequestSchema>;
      try {
        body = validate(LoginRequestSchema, request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

      const { email, password } = body;

      try {
        const authClient = createSupabaseAuthClient();
        const { data, error } = await authClient.auth.signInWithPassword({
          email,
          password,
        });

        if (error || !data.user) {
          const errorCode =
            (error as { code?: string } | null)?.code ?? '';
          const errorMessage = (error?.message ?? '').toLowerCase();
          const needsConfirmation =
            errorCode === 'email_not_confirmed' ||
            errorMessage.includes('email not confirmed');
          return reply.status(needsConfirmation ? 403 : 401).send({
            ok: false,
            requestId,
            error: {
              code: needsConfirmation ? 'EMAIL_NOT_CONFIRMED' : 'INVALID_CREDENTIALS',
              message: needsConfirmation
                ? 'Please confirm your email address before signing in. Check your inbox for the confirmation link.'
                : 'Invalid email or password.',
              status: needsConfirmation ? 403 : 401,
            },
          });
        }

        await maybeProvisionConfiguredOwner(request.log, requestId, {
          id: data.user.id,
          email: data.user.email ?? email,
          emailConfirmed: !!data.user.email_confirmed_at,
        });

        return reply.send({
          ok: true,
          requestId,
          accessToken: data.session?.access_token ?? '',
          refreshToken: data.session?.refresh_token ?? '',
          expiresIn: data.session?.expires_in ?? 0,
          user: {
            id: data.user.id,
            email: data.user.email ?? email,
            emailConfirmed: !!data.user.email_confirmed_at,
          },
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'login error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'LOGIN_ERROR',
            message: 'An unexpected error occurred during login.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Logout ---
  fastify.post(
    '/logout',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const authHeader = request.headers.authorization;

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing or invalid authorization header.',
            status: 401,
          },
        });
      }

      const accessToken = authHeader.substring(7);
      const user = await authenticateUser(accessToken);

      if (!user) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or expired session.',
            status: 401,
          },
        });
      }

      try {
        // An unauthenticated client instance has no persisted session, so
        // supabase.auth.signOut() was a no-op. Use the admin API to revoke the
        // presented session server-side; scope 'local' leaves the user's other
        // devices signed in.
        const authClient = createSupabaseAuthClient();
        const { error } = await authClient.auth.admin.signOut(accessToken, 'local');

        if (error) {
          request.log.error(
            {
              requestId,
              userId: user.id,
              status: error.status,
              code: error.code,
            },
            'logout session revocation failed',
          );
          return reply.status(500).send({
            ok: false,
            requestId,
            error: {
              code: 'LOGOUT_ERROR',
              message: 'An unexpected error occurred during logout.',
              status: 500,
            },
          });
        }

        return reply.send({ ok: true, requestId });
      } catch (err) {
        request.log.error({ requestId, err }, 'logout error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'LOGOUT_ERROR',
            message: 'An unexpected error occurred during logout.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Refresh session ---
  fastify.post(
    '/refresh',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: { refreshToken: string };
      try {
        body = validate(z.object({ refreshToken: z.string().min(1) }), request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

      const { refreshToken } = body;

      try {
        const authClient = createSupabaseAuthClient();
        const { data, error } = await authClient.auth.refreshSession({
          refresh_token: refreshToken,
        });

        if (error || !data.user) {
          return reply.status(401).send({
            ok: false,
            requestId,
            error: {
              code: 'REFRESH_FAILED',
              message: error?.message ?? 'Session refresh failed.',
              status: 401,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          accessToken: data.session?.access_token ?? '',
          refreshToken: data.session?.refresh_token ?? '',
          expiresIn: data.session?.expires_in ?? 0,
          user: {
            id: data.user.id,
            email: data.user.email ?? '',
            emailConfirmed: !!data.user.email_confirmed_at,
          },
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'refresh error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'REFRESH_ERROR',
            message: 'An unexpected error occurred during session refresh.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Password recovery ---
  fastify.post(
    '/password-recovery',
    { preHandler: passwordRecoveryRateLimiter },
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: z.infer<typeof PasswordRecoveryRequestSchema>;
      try {
        body = validate(PasswordRecoveryRequestSchema, request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

      const { email } = body;
      const redirectOrigin = getPasswordRecoveryRedirectOrigin(
        request.headers.origin,
        getEnv().ALLOWED_ORIGINS.split(','),
      );

      if (!redirectOrigin) {
        request.log.warn({ requestId }, 'password recovery origin is not allowlisted');
        return reply.send({ ok: true, requestId });
      }

      try {
        const authClient = createSupabaseAuthClient();
        await authClient.auth.resetPasswordForEmail(email, {
          redirectTo: `${redirectOrigin}/reset-password`,
        });

        // Always return success to prevent email enumeration
        return reply.send({ ok: true, requestId });
      } catch (err) {
        // Always return success to prevent email enumeration
        request.log.warn({ requestId, err }, 'password recovery warning');
        return reply.send({ ok: true, requestId });
      }
    }
  );

  // --- Get current user profile ---
  fastify.get(
    '/me',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const authHeader = request.headers.authorization;

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing or invalid authorization header.',
            status: 401,
          },
        });
      }

      const accessToken = authHeader.substring(7);
      const user = await authenticateUser(accessToken);

      if (!user) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or expired session.',
            status: 401,
          },
        });
      }

      try {
        const supabase = getSupabaseUser(accessToken);
        const { data: profile, error } = await supabase
          .from('profiles')
          .select('id, email, display_name, locale, status, created_at')
          .eq('id', user.id)
          .single();

        if (error || !profile) {
          return reply.status(404).send({
            ok: false,
            requestId,
            error: {
              code: 'PROFILE_NOT_FOUND',
              message: 'Profile not found.',
              status: 404,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          profile: {
            id: profile.id,
            email: profile.email,
            emailConfirmed: user.emailConfirmed,
            displayName: profile.display_name ?? undefined,
            locale: profile.locale,
            status: profile.status,
            createdAt: profile.created_at,
          },
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'profile fetch error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'PROFILE_ERROR',
            message: 'An unexpected error occurred while fetching profile.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Update current user profile ---
  fastify.patch(
    '/me',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const authHeader = request.headers.authorization;

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing or invalid authorization header.',
            status: 401,
          },
        });
      }

      const accessToken = authHeader.substring(7);
      const user = await authenticateUser(accessToken);

      if (!user) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or expired session.',
            status: 401,
          },
        });
      }

      let body: z.infer<typeof UpdateProfileRequestSchema>;
      try {
        body = validate(UpdateProfileRequestSchema, request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

      const { displayName, locale } = body;

      // Field restrictions: status and email are server-controlled and cannot be updated here.
      const updates: Record<string, unknown> = {};
      if (displayName !== undefined) updates.display_name = displayName;
      if (locale !== undefined) updates.locale = locale;

      if (Object.keys(updates).length === 0) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'NO_UPDATES',
            message: 'No updatable fields provided.',
            status: 400,
          },
        });
      }

      try {
        const supabase = getSupabaseUser(accessToken);
        const { data: profile, error } = await supabase
          .from('profiles')
          .update(updates)
          .eq('id', user.id)
          .select('id, email, display_name, locale, status, created_at')
          .single();

        if (error || !profile) {
          return reply.status(404).send({
            ok: false,
            requestId,
            error: {
              code: 'PROFILE_NOT_FOUND',
              message: 'Profile not found.',
              status: 404,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          profile: {
            id: profile.id,
            email: profile.email,
            emailConfirmed: user.emailConfirmed,
            displayName: profile.display_name ?? undefined,
            locale: profile.locale,
            status: profile.status,
            createdAt: profile.created_at,
          },
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'profile update error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'PROFILE_UPDATE_ERROR',
            message: 'An unexpected error occurred while updating profile.',
            status: 500,
          },
        });
      }
    }
  );

  // --- OAuth: Get configured providers ---
  fastify.get(
    '/oauth/providers',
    async (_request, reply) => {
      const requestId = _request.id ?? 'unknown';
      const providers = getConfiguredOAuthProviders().map((p) => ({
        provider: p,
        configured: true,
      }));

      return reply.send({
        ok: true,
        requestId,
        providers,
      });
    }
  );

  // --- OAuth: Initiate authorization ---
  fastify.post(
    '/oauth/authorize',
    { preHandler: oauthRateLimiter },
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: z.infer<typeof OAuthInitiateRequestSchema>;
      try {
        body = OAuthInitiateRequestSchema.parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

      const { provider } = body;

      if (!isOAuthProviderConfigured(provider)) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'PROVIDER_NOT_CONFIGURED',
            message: `OAuth provider not configured: ${provider}`,
            status: 400,
          },
        });
      }

      try {
        if (body.redirectTo && !resolveOAuthCallbackUrl(body.redirectTo)) {
          return reply.status(400).send({
            ok: false,
            requestId,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'OAuth redirect URL is not an allowlisted Website callback.',
              status: 400,
            },
          });
        }

        const { authorizationUrl, state, codeVerifier } =
          generateOAuthAuthorizationUrl(provider, body.redirectTo);

        return reply.send({
          ok: true,
          requestId,
          provider,
          authorizationUrl,
          state,
          codeVerifier,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'oauth authorize error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'OAUTH_AUTHORIZE_ERROR',
            message: 'An unexpected error occurred while initiating OAuth.',
            status: 500,
          },
        });
      }
    }
  );

  // --- OAuth: Callback (exchange code for session) ---
  fastify.post(
    '/oauth/callback',
    { preHandler: oauthRateLimiter },
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: z.infer<typeof OAuthCallbackRequestSchema>;
      try {
        body = OAuthCallbackRequestSchema.parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

      const { provider, code, state } = body;

      if (!isOAuthProviderConfigured(provider)) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'PROVIDER_NOT_CONFIGURED',
            message: `OAuth provider not configured: ${provider}`,
            status: 400,
          },
        });
      }

      if (!verifyOAuthState(state, provider)) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'INVALID_OAUTH_STATE',
            message: 'OAuth state is invalid or expired.',
            status: 400,
          },
        });
      }

      try {
        const adminClient = getSupabaseAdmin();
        const result = await exchangeOAuthCode(
          adminClient,
          provider,
          code,
          body.codeVerifier,
        );

        // Ensure profile exists for the OAuth user
        await ensureProfileForOAuthUser(adminClient, result.user.id, result.user.email);

        await maybeProvisionConfiguredOwner(request.log, requestId, result.user);

        return reply.send({
          ok: true,
          requestId,
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          expiresIn: result.expiresIn,
          user: {
            id: result.user.id,
            email: result.user.email,
            emailConfirmed: result.user.emailConfirmed,
            provider: result.user.provider,
            isNewUser: result.user.isNewUser,
          },
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'oauth callback error');
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'OAUTH_CALLBACK_ERROR',
            message: 'Unable to complete provider sign-in. Please try again or use email and password.',
            status: 400,
          },
        });
      }
    }
  );

  // --- OAuth: Account linking ---
  fastify.post(
    '/oauth/link',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: z.infer<typeof AccountLinkRequestSchema>;
      try {
        body = AccountLinkRequestSchema.parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

      const { provider, code } = body;

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing or invalid authorization header.',
            status: 401,
          },
        });
      }

      const accessToken = authHeader.substring(7);
      const user = await authenticateUser(accessToken);
      if (!user) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or expired session.',
            status: 401,
          },
        });
      }

      try {
        const adminClient = getSupabaseAdmin();
        const result = await exchangeOAuthCode(
          adminClient,
          provider,
          code,
          body.codeVerifier ?? '',
        );

        // Verify the linked account matches the current user
        if (result.user.id !== user.id) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: 'ACCOUNT_MISMATCH',
              message: 'OAuth account does not match current user.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          provider,
          linked: true,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'oauth account link error');
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'ACCOUNT_LINK_ERROR',
            message: err instanceof Error ? err.message : 'Account linking failed.',
            status: 400,
          },
        });
      }
    }
  );
};

export default authPlugin;
