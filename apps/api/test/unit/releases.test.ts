import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkForUpdate, listReleaseChannels, listReleases } from '../../src/modules/releases/releases.service.js';

type MockUserClientOptions = {
  channelError?: { code: string };
  releases?: any[];
  releaseError?: { code: string };
  assets?: any[];
  assetError?: { code: string };
};

// Mock Supabase user client - uses chain objects for proper method chaining
function mockUserClient(options: MockUserClientOptions = {}) {
  const channelChain: any = {};
  channelChain.select = vi.fn().mockReturnValue(channelChain);
  channelChain.eq = vi.fn().mockReturnValue(channelChain);
  channelChain.single = vi.fn().mockResolvedValue(options.channelError
    ? { data: null, error: options.channelError }
    : { data: { id: 'ch-1', channel_id: 'stable', name: 'Stable', is_active: true }, error: null });
  const releasesChain: any = {};
  releasesChain.select = vi.fn().mockReturnValue(releasesChain);
  releasesChain.eq = vi.fn().mockReturnValue(releasesChain);
  releasesChain.order = vi.fn().mockReturnValue(releasesChain);
  releasesChain.then = vi.fn().mockImplementation((resolve) =>
    resolve({
      data: options.releases ?? [
        {
          id: 'rel-1',
          channel_id: 'ch-1',
          version: '1.0.0',
          platform: 'windows',
          architecture: 'x64',
          min_supported_version: '0.9.0',
          is_mandatory: false,
          rollout_percentage: 100,
          release_notes: 'Initial release',
          is_rollback_compatible: true,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
      error: options.releaseError ?? null,
    })
  );
  const assetsChain: any = {};
  assetsChain.select = vi.fn().mockReturnValue(assetsChain);
  assetsChain.eq = vi.fn().mockReturnValue(assetsChain);
  assetsChain.in = vi.fn().mockReturnValue(assetsChain);
  assetsChain.then = vi.fn().mockImplementation((resolve) =>
    resolve({
      data: options.assets ?? [
        {
          id: 'asset-1',
          release_id: 'rel-1',
          asset_id: 'asset-1',
          asset_type: 'installer',
          package_url: 'https://storage.example.com/installer.exe',
          package_hash_sha256: 'abc123',
          package_size_bytes: 50000000,
          signed_metadata: 'signed-metadata',
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
      error: options.assetError ?? null,
    })
  );
  return {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === 'update_channels') {
        return channelChain;
      }
      if (table === 'desktop_releases') {
        return releasesChain;
      }
      if (table === 'release_assets') {
        return assetsChain;
      }
      return {};
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('checkForUpdate', () => {
  it('returns update available when newer version exists', async () => {
    const userClient = mockUserClient();
    const result = await checkForUpdate(userClient as any, {
      platform: 'windows',
      architecture: 'x64',
      currentVersion: '0.9.0',
      channel: 'stable',
      userId: 'user-1',
    });

    expect(result.ok).toBe(true);
    expect(result.updateAvailable).toBe(true);
    expect(result.release).toBeDefined();
    expect(result.release?.version).toBe('1.0.0');
    expect(result.assets.length).toBe(1);
  });

  it('returns no update when current version is latest', async () => {
    const userClient = mockUserClient();
    const result = await checkForUpdate(userClient as any, {
      platform: 'windows',
      architecture: 'x64',
      currentVersion: '1.0.0',
      channel: 'stable',
      userId: 'user-1',
    });

    expect(result.ok).toBe(true);
    expect(result.updateAvailable).toBe(false);
    expect(result.release).toBeUndefined();
    expect(result.assets).toEqual([]);
  });

  it('returns no update when channel not found', async () => {
    const chain = {};
    chain.select = vi.fn().mockReturnValue(chain);
    chain.eq = vi.fn().mockReturnValue(chain);
    chain.single = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'PGRST116' },
    });
    const userClient = {
      from: vi.fn().mockReturnValue(chain),
    } as any;
    const result = await checkForUpdate(userClient as any, {
      platform: 'windows',
      architecture: 'x64',
      currentVersion: '0.9.0',
      channel: 'nonexistent',
      userId: 'user-1',
    });

    expect(result.ok).toBe(true);
    expect(result.updateAvailable).toBe(false);
  });

  it('uses semantic version ordering for prereleases and releases', async () => {
    const userClient = mockUserClient({
      releases: [
        { id: 'rel-rc', channel_id: 'ch-1', version: '1.2.0-rc.1', platform: 'windows', architecture: 'x64', rollout_percentage: 100 },
        { id: 'rel-final', channel_id: 'ch-1', version: '1.2.0', platform: 'windows', architecture: 'x64', rollout_percentage: 100 },
        { id: 'rel-beta', channel_id: 'ch-1', version: '1.2.0-beta.10', platform: 'windows', architecture: 'x64', rollout_percentage: 100 },
      ],
      assets: [
        { id: 'asset-rc', release_id: 'rel-rc', asset_type: 'installer' },
        { id: 'asset-final', release_id: 'rel-final', asset_type: 'installer' },
        { id: 'asset-beta', release_id: 'rel-beta', asset_type: 'installer' },
      ],
    });

    const result = await checkForUpdate(userClient as any, {
      platform: 'windows',
      architecture: 'x64',
      currentVersion: '1.2.0-beta.2',
      channel: 'stable',
      userId: 'user-1',
    });

    expect(result.release?.version).toBe('1.2.0');
  });

  it('orders numeric prerelease identifiers by value', async () => {
    const userClient = mockUserClient({
      releases: [
        { id: 'rel-3', channel_id: 'ch-1', version: '1.2.0-beta.3', platform: 'windows', architecture: 'x64', rollout_percentage: 100 },
        { id: 'rel-10', channel_id: 'ch-1', version: '1.2.0-beta.10', platform: 'windows', architecture: 'x64', rollout_percentage: 100 },
      ],
      assets: [
        { id: 'asset-3', release_id: 'rel-3', asset_type: 'installer' },
        { id: 'asset-10', release_id: 'rel-10', asset_type: 'installer' },
      ],
    });

    const result = await checkForUpdate(userClient as any, {
      platform: 'windows',
      architecture: 'x64',
      currentVersion: '1.2.0-beta.2',
      channel: 'stable',
      userId: 'user-1',
    });

    expect(result.release?.version).toBe('1.2.0-beta.10');
  });

  it('applies stable per-user rollout cohorts and excludes zero percent', async () => {
    const userClient = mockUserClient({
      releases: [
        { id: 'rel-1', channel_id: 'ch-1', version: '1.1.0', platform: 'windows', architecture: 'x64', rollout_percentage: 50 },
      ],
    });
    const params = {
      platform: 'windows' as const,
      architecture: 'x64' as const,
      currentVersion: '1.0.0',
      channel: 'stable',
    };

    const excludedUser = await checkForUpdate(userClient as any, { ...params, userId: 'rollout-user-0' });
    const includedUser = await checkForUpdate(userClient as any, { ...params, userId: 'rollout-user-1' });
    const repeatedUser = await checkForUpdate(userClient as any, { ...params, userId: 'rollout-user-0' });

    expect(excludedUser.updateAvailable).toBe(false);
    expect(includedUser.updateAvailable).toBe(true);
    expect(repeatedUser.updateAvailable).toBe(excludedUser.updateAvailable);
  });

  it('excludes releases at zero percent rollout', async () => {
    const userClient = mockUserClient({
      releases: [
        { id: 'rel-1', channel_id: 'ch-1', version: '1.1.0', platform: 'windows', architecture: 'x64', rollout_percentage: 0 },
      ],
    });
    const result = await checkForUpdate(userClient as any, {
      platform: 'windows',
      architecture: 'x64',
      currentVersion: '1.0.0',
      channel: 'stable',
      userId: 'rollout-user-1',
    });

    expect(result.updateAvailable).toBe(false);
  });

  it('does not offer a release without an installer asset', async () => {
    const userClient = mockUserClient({
      assets: [{ id: 'asset-1', release_id: 'rel-1', asset_type: 'checksum' }],
    });
    const result = await checkForUpdate(userClient as any, {
      platform: 'windows',
      architecture: 'x64',
      currentVersion: '0.9.0',
      channel: 'stable',
      userId: 'user-1',
    });

    expect(result.updateAvailable).toBe(false);
    expect(result.assets).toEqual([]);
  });

  it('propagates channel database errors other than a missing channel', async () => {
    const userClient = mockUserClient({ channelError: { code: '08006' } });

    await expect(checkForUpdate(userClient as any, {
      platform: 'windows',
      architecture: 'x64',
      currentVersion: '0.9.0',
      channel: 'stable',
      userId: 'user-1',
    })).rejects.toMatchObject({ code: '08006' });
  });
});

describe('listReleaseChannels', () => {
  it('returns active release channels', async () => {
    const chain: any = {};
    chain.select = vi.fn().mockReturnValue(chain);
    chain.eq = vi.fn().mockReturnValue(chain);
    chain.order = vi.fn().mockReturnValue(chain);
    chain.single = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'PGRST116' },
    });
    const userClient = {
      from: vi.fn().mockReturnValue(chain),
    } as any;
    const result = await listReleaseChannels(userClient as any);
    expect(result.channels).toEqual([]);
  });
});

describe('listReleases', () => {
  it('returns releases list', async () => {
    const releaseChain: any = {};
    releaseChain.select = vi.fn().mockReturnValue(releaseChain);
    releaseChain.order = vi.fn().mockResolvedValue({ data: [], error: null });
    const adminClient = {
      from: vi.fn().mockReturnValue(releaseChain),
    } as any;
    const result = await listReleases(adminClient as any);
    expect(result.releases).toEqual([]);
  });
});
