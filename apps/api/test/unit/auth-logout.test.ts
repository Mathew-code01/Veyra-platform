import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import authPlugin from '../../src/modules/auth/auth.routes.js';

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

describe('POST /api/v1/auth/logout', () => {
  let adminSignOut: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    adminSignOut = vi.fn().mockResolvedValue({ data: null, error: null });
    mocks.createSupabaseAuthClient.mockReturnValue({
      auth: { admin: { signOut: adminSignOut } },
    });
    mocks.getSupabaseAdmin.mockReturnValue({
      auth: { admin: { signOut: vi.fn() } },
    });
    mocks.authenticateUser.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      emailConfirmed: true,
    });
  });

  it('revokes the presented session with the admin API and returns ok', async () => {
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { authorization: 'Bearer access-token-1' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: true });
      expect(mocks.authenticateUser).toHaveBeenCalledWith('access-token-1');
      expect(adminSignOut).toHaveBeenCalledWith('access-token-1', 'local');
      // Logout revokes via an isolated auth client, never the shared admin client.
      expect(mocks.createSupabaseAuthClient).toHaveBeenCalled();
      expect(mocks.getSupabaseAdmin).not.toHaveBeenCalled();
      expect(mocks.getSupabaseUser).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  }, 60000);

  it('requires an authorization header', async () => {
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
      });

      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe('UNAUTHORIZED');
      expect(mocks.authenticateUser).not.toHaveBeenCalled();
      expect(adminSignOut).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  }, 60000);

  it('rejects an invalid or already revoked access token without calling the admin API', async () => {
    mocks.authenticateUser.mockResolvedValue(null);
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { authorization: 'Bearer revoked-token' },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe('UNAUTHORIZED');
      expect(adminSignOut).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  }, 60000);

  it('surfaces a revocation failure without leaking provider details', async () => {
    adminSignOut.mockResolvedValue({
      data: null,
      error: {
        status: 500,
        code: 'unexpected_failure',
        message: 'internal provider detail',
      },
    });
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { authorization: 'Bearer access-token-1' },
      });

      expect(response.statusCode).toBe(500);
      expect(response.json().error.code).toBe('LOGOUT_ERROR');
      expect(response.body).not.toContain('internal provider detail');
    } finally {
      await app.close();
    }
  }, 60000);
});
