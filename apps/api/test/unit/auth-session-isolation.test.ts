import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import authPlugin from '../../src/modules/auth/auth.routes.js';
import { loadEnv, resetEnv } from '../../src/config/env.js';

const mocks = vi.hoisted(() => ({
  createSupabaseAuthClient: vi.fn(),
  getSupabaseAdmin: vi.fn(),
  getSupabaseUser: vi.fn(),
  authenticateUser: vi.fn(),
}));

vi.mock('../../src/integrations/supabase/client.js', () => ({
  createSupabaseAuthClient: mocks.createSupabaseAuthClient,
  getSupabaseAdmin: mocks.getSupabaseAdmin,
  getSupabaseUser: mocks.getSupabaseUser,
}));

vi.mock('../../src/modules/auth/auth.service.js', () => ({
  authenticateUser: mocks.authenticateUser,
}));

async function createApp() {
  const app = Fastify({ logger: false });
  await app.register(authPlugin, { prefix: '/api/v1/auth' });
  return app;
}

describe('auth routes keep GoTrue sessions off the shared admin client', () => {
  let adminSignIn: ReturnType<typeof vi.fn>;
  let adminSignUp: ReturnType<typeof vi.fn>;
  let adminProfileUpsert: ReturnType<typeof vi.fn>;
  let authSignIn: ReturnType<typeof vi.fn>;
  let authSignUp: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetEnv();
    loadEnv();
    adminSignIn = vi.fn();
    adminSignUp = vi.fn();
    adminProfileUpsert = vi.fn().mockResolvedValue({ error: null });
    authSignIn = vi.fn().mockResolvedValue({
      data: {
        user: { id: 'user-1', email: 'user@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' },
        session: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 },
      },
      error: null,
    });
    authSignUp = vi.fn().mockResolvedValue({
      data: {
        user: { id: 'user-2', email: 'new@example.com', email_confirmed_at: null },
        session: null,
      },
      error: null,
    });
    mocks.createSupabaseAuthClient.mockImplementation(() => ({
      auth: {
        signInWithPassword: authSignIn,
        signUp: authSignUp,
      },
    }));
    mocks.getSupabaseAdmin.mockReturnValue({
      auth: { signInWithPassword: adminSignIn, signUp: adminSignUp },
      from: vi.fn(() => ({ upsert: adminProfileUpsert })),
    });
  });

  it('login authenticates on an isolated auth client, not the shared admin client', async () => {
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'user@example.com', password: 'CorrectHorse1!' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: true, accessToken: 'access-1' });
      expect(mocks.createSupabaseAuthClient).toHaveBeenCalledTimes(1);
      expect(authSignIn).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'CorrectHorse1!',
      });
      expect(adminSignIn).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  }, 60000);

  it('registration uses the isolated auth client and writes the profile with the admin client', async () => {
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: { email: 'new@example.com', password: 'CorrectHorse1!' },
      });

      expect(response.statusCode).toBe(201);
      expect(authSignUp).toHaveBeenCalledTimes(1);
      expect(adminSignUp).not.toHaveBeenCalled();
      expect(adminProfileUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'user-2', email: 'new@example.com' }),
        { onConflict: 'id', ignoreDuplicates: true },
      );
    } finally {
      await app.close();
    }
  }, 60000);
});
