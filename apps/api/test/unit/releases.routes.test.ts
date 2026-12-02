import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSupabaseAdmin } from '../../src/integrations/supabase/client.js';
import releasesPlugin from '../../src/modules/releases/releases.routes.js';

const mocks = vi.hoisted(() => ({
  authenticateUser: vi.fn(),
  getSupabaseAdmin: vi.fn(),
  hasAdminRole: vi.fn(),
  listReleases: vi.fn(),
}));

vi.mock('../../src/modules/auth/auth.service.js', () => ({
  authenticateUser: mocks.authenticateUser,
}));

vi.mock('../../src/integrations/supabase/client.js', () => ({
  getSupabaseAdmin: mocks.getSupabaseAdmin,
  getSupabaseUser: vi.fn(),
}));

vi.mock('../../src/modules/admin/admin.service.js', () => ({
  hasAdminRole: mocks.hasAdminRole,
}));

vi.mock('../../src/modules/releases/releases.service.js', () => ({
  checkForUpdate: vi.fn(),
  listReleaseChannels: vi.fn(),
  listReleases: mocks.listReleases,
}));

const adminClient = {} as ReturnType<typeof getSupabaseAdmin>;

async function createApp() {
  const app = Fastify({ logger: false });
  await app.register(releasesPlugin, { prefix: '/api/v1/releases' });
  return app;
}

describe('GET /api/v1/releases', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateUser.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      emailConfirmed: true,
    });
    mocks.getSupabaseAdmin.mockReturnValue(adminClient);
    mocks.hasAdminRole.mockResolvedValue(false);
    mocks.listReleases.mockResolvedValue({ releases: [] });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('rejects authenticated users without the admin role', async () => {
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/releases',
        headers: { authorization: 'Bearer access-token' },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
      expect(mocks.hasAdminRole).toHaveBeenCalledWith(adminClient, 'user-1', 'admin');
      expect(mocks.listReleases).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('lists releases for administrators', async () => {
    mocks.hasAdminRole.mockResolvedValue(true);
    mocks.listReleases.mockResolvedValue({
      releases: [{ id: 'release-1', version: '1.0.0' }],
    });
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/releases',
        headers: { authorization: 'Bearer access-token' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        ok: true,
        releases: [{ id: 'release-1', version: '1.0.0' }],
      });
      expect(mocks.listReleases).toHaveBeenCalledWith(adminClient);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/releases/check', () => {
  it('rejects invalid SemVer before authenticating', async () => {
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/releases/check',
        payload: {
          platform: 'windows',
          architecture: 'x64',
          currentVersion: '1.2.0-beta.01',
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_ERROR' },
      });
      expect(mocks.authenticateUser).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
