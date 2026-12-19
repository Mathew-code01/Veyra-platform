import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  exchangeOAuthCode,
  generateOAuthAuthorizationUrl,
  resolveOAuthCallbackUrl,
} from '../../src/modules/auth/oauth.service.js';
import { verifyOAuthState } from '../../src/modules/auth/oauth-state.js';

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = {
    ...originalEnv,
    NODE_ENV: 'test',
    OAUTH_STATE_SECRET: 'test-oauth-state-secret-with-length',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    GOOGLE_CLIENT_ID: 'google-id',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    GITHUB_CLIENT_ID: 'github-id',
    GITHUB_CLIENT_SECRET: 'github-secret',
    ALLOWED_ORIGINS: 'http://localhost:5173,https://veyra.example',
    WEBSITE_URL: 'http://localhost:5173',
  };
});

afterEach(() => {
  process.env = originalEnv;
  vi.restoreAllMocks();
});

describe('OAuth callback allowlist', () => {
  it('accepts only the Website /callback route on an allowlisted origin', () => {
    expect(resolveOAuthCallbackUrl('http://localhost:5173/callback')).toBe(
      'http://localhost:5173/callback',
    );
    expect(resolveOAuthCallbackUrl('https://veyra.example/callback')).toBe(
      'https://veyra.example/callback',
    );
    expect(resolveOAuthCallbackUrl('https://evil.example/callback')).toBeNull();
    expect(resolveOAuthCallbackUrl('http://localhost:5173/desktop-auth')).toBeNull();
    expect(resolveOAuthCallbackUrl('http://localhost:5173/callback#token')).toBeNull();
  });
});

describe('Supabase-hosted OAuth authorization', () => {
  it('builds a Supabase authorize URL with PKCE and signed state', () => {
    const result = generateOAuthAuthorizationUrl('google', 'http://localhost:5173/callback');

    expect(result.authorizationUrl.startsWith('https://example.supabase.co/auth/v1/authorize?')).toBe(true);
    const url = new URL(result.authorizationUrl);
    expect(url.searchParams.get('provider')).toBe('google');
    expect(url.searchParams.get('code_challenge_method')).toBe('s256');

    const expectedChallenge = createHash('sha256')
      .update(result.codeVerifier)
      .digest('base64url');
    expect(url.searchParams.get('code_challenge')).toBe(expectedChallenge);

    const redirectTo = new URL(url.searchParams.get('redirect_to') ?? '');
    expect(redirectTo.origin).toBe('http://localhost:5173');
    expect(redirectTo.pathname).toBe('/callback');
    expect(redirectTo.searchParams.get('provider')).toBe('google');
    expect(redirectTo.searchParams.get('state')).toBe(result.state);
    expect(verifyOAuthState(result.state, 'google')).toBe(true);
    expect(verifyOAuthState(result.state, 'github')).toBe(false);
  });

  it('rejects a non-allowlisted callback redirect', () => {
    expect(() =>
      generateOAuthAuthorizationUrl('github', 'https://evil.example/callback'),
    ).toThrow(/allowlisted Website callback/);
  });
});

describe('Supabase PKCE code exchange', () => {
  it('exchanges the code and verifier and returns a normalized session', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 3600,
          user: {
            id: 'user-1',
            email: 'person@example.com',
            email_confirmed_at: '2026-01-01T00:00:00Z',
            created_at: '2020-01-01T00:00:00Z',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await exchangeOAuthCode(
      {} as never,
      'google',
      'auth-code',
      'verifier-value',
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.supabase.co/auth/v1/token?grant_type=pkce');
    expect(JSON.parse(String(init.body))).toEqual({
      auth_code: 'auth-code',
      code_verifier: 'verifier-value',
    });
    expect(result).toMatchObject({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresIn: 3600,
      user: {
        id: 'user-1',
        email: 'person@example.com',
        emailConfirmed: true,
        provider: 'google',
        isNewUser: false,
      },
    });
  });

  it('surfaces a provider error without returning partial session data', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error_description: 'invalid_grant' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(
      exchangeOAuthCode({} as never, 'github', 'bad-code', 'verifier-value'),
    ).rejects.toThrow('invalid_grant');
  });

  it('requires a PKCE verifier', async () => {
    await expect(
      exchangeOAuthCode({} as never, 'google', 'code', ''),
    ).rejects.toThrow(/PKCE verifier/);
  });
});
