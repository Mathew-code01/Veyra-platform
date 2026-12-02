import { createHash } from 'node:crypto';
import { getSupabaseAdmin, getSupabaseUser } from '../../integrations/supabase/client.js';

/**
 * Check for the latest compatible release for a given platform/architecture.
 * Returns release metadata and authorized download references.
 * Desktop verifies package and signed metadata before applying.
 */
export async function checkForUpdate(
  userClient: ReturnType<typeof getSupabaseUser>,
  params: {
    platform: 'windows' | 'macos' | 'linux';
    architecture: 'x64' | 'arm64';
    currentVersion: string;
    channel: string;
    userId: string;
  },
) {
  const { platform, architecture, currentVersion, channel, userId } = params;

  // Get the channel
  const { data: channelData, error: channelError } = await userClient
    .from('update_channels')
    .select('id, channel_id, name, is_active')
    .eq('channel_id', channel)
    .eq('is_active', true)
    .single();

  if (channelError?.code === 'PGRST116') {
    return {
      ok: true,
      updateAvailable: false,
      release: undefined,
      assets: [],
    };
  }
  if (channelError) throw channelError;
  if (!channelData) {
    return {
      ok: true,
      updateAvailable: false,
      release: undefined,
      assets: [],
    };
  }

  // Get non-revoked releases for this channel, platform, and architecture.
  const { data: releases, error: releaseError } = await userClient
    .from('desktop_releases')
    .select('*')
    .eq('channel_id', channelData.id)
    .eq('platform', platform)
    .eq('architecture', architecture)
    .eq('is_revoked', false);

  if (releaseError) throw releaseError;

  const candidates = (releases ?? [])
    .filter((release) =>
      compareReleaseVersions(release.version, currentVersion) > 0 &&
      isInRollout(release.id, userId, release.rollout_percentage),
    )
    .sort((left, right) => compareReleaseVersions(right.version, left.version));

  if (candidates.length === 0) {
    return {
      ok: true,
      updateAvailable: false,
      release: undefined,
      assets: [],
    };
  }

  // A metadata-only release must not appear as an installable update.
  const { data: assets, error: assetError } = await userClient
    .from('release_assets')
    .select('release_id, id, asset_id, asset_type, package_url, package_hash_sha256, package_size_bytes, signed_metadata, signature, created_at')
    .in('release_id', candidates.map((release) => release.id));

  if (assetError) throw assetError;

  const latestRelease = candidates.find((release) =>
    (assets ?? []).some((asset) =>
      asset.release_id === release.id && asset.asset_type === 'installer',
    ),
  );
  if (!latestRelease) {
    return {
      ok: true,
      updateAvailable: false,
      release: undefined,
      assets: [],
    };
  }

  return {
    ok: true,
    updateAvailable: true,
    release: {
      id: latestRelease.id,
      channelId: latestRelease.channel_id,
      channelIdText: channel,
      version: latestRelease.version,
      platform: latestRelease.platform,
      architecture: latestRelease.architecture,
      minSupportedVersion: latestRelease.min_supported_version ?? undefined,
      isMandatory: latestRelease.is_mandatory,
      rolloutPercentage: latestRelease.rollout_percentage,
      releaseNotes: latestRelease.release_notes ?? undefined,
      isRollbackCompatible: latestRelease.is_rollback_compatible,
      createdAt: latestRelease.created_at,
    },
    assets: (assets ?? [])
      .filter((asset) => asset.release_id === latestRelease.id)
      .map((a) => ({
        id: a.id,
        assetId: a.asset_id,
        assetType: a.asset_type,
        packageUrl: a.package_url,
        packageHashSha256: a.package_hash_sha256,
        packageSizeBytes: a.package_size_bytes ?? undefined,
        signedMetadata: a.signed_metadata ?? undefined,
        createdAt: a.created_at,
      })),
  };
}

type PrereleaseIdentifier = { numeric: boolean; value: string };
type ParsedReleaseVersion = {
  major: string;
  minor: string;
  patch: string;
  prerelease: PrereleaseIdentifier[] | null;
};

function parseReleaseVersion(value: string): ParsedReleaseVersion {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match) throw new Error(`Invalid release version: ${value}`);

  const prerelease = match[4]?.split('.').map((identifier) => {
    const numeric = /^\d+$/.test(identifier);
    if (numeric && identifier.length > 1 && identifier.startsWith('0')) {
      throw new Error(`Invalid release version: ${value}`);
    }
    return { numeric, value: identifier };
  }) ?? null;

  return {
    major: match[1],
    minor: match[2],
    patch: match[3],
    prerelease,
  };
}

function compareNumericIdentifiers(left: string, right: string): number {
  if (left.length !== right.length) return left.length > right.length ? 1 : -1;
  if (left === right) return 0;
  return left > right ? 1 : -1;
}

function compareReleaseVersions(left: string, right: string): number {
  const a = parseReleaseVersion(left);
  const b = parseReleaseVersion(right);
  for (const key of ['major', 'minor', 'patch'] as const) {
    const comparison = compareNumericIdentifiers(a[key], b[key]);
    if (comparison !== 0) return comparison;
  }

  if (!a.prerelease && !b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;

  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = a.prerelease[index];
    const rightIdentifier = b.prerelease[index];
    if (!leftIdentifier || !rightIdentifier) return leftIdentifier ? 1 : -1;
    if (leftIdentifier.numeric && rightIdentifier.numeric) {
      const comparison = compareNumericIdentifiers(leftIdentifier.value, rightIdentifier.value);
      if (comparison !== 0) return comparison;
    } else if (leftIdentifier.numeric !== rightIdentifier.numeric) {
      return leftIdentifier.numeric ? -1 : 1;
    } else if (leftIdentifier.value !== rightIdentifier.value) {
      return leftIdentifier.value > rightIdentifier.value ? 1 : -1;
    }
  }
  return 0;
}

function isInRollout(releaseId: string, userId: string, percentage: number): boolean {
  if (percentage >= 100) return true;
  if (percentage <= 0) return false;
  const bucket = createHash('sha256')
    .update(`${releaseId}:${userId}`)
    .digest()
    .readUInt32BE(0) % 100;
  return bucket < percentage;
}

/**
 * List all release channels.
 */
export async function listReleaseChannels(
  userClient: ReturnType<typeof getSupabaseUser>,
) {
  const { data, error } = await userClient
    .from('update_channels')
    .select('id, channel_id, name, description, is_active, created_at')
    .eq('is_active', true)
    .order('channel_id', { ascending: true });

  if (error) throw error;

  return {
    channels: (data ?? []).map((c) => ({
      id: c.id,
      channelId: c.channel_id,
      name: c.name,
      description: c.description ?? undefined,
      isActive: c.is_active,
      createdAt: c.created_at,
    })),
  };
}

/**
 * List releases (admin operation).
 */
export async function listReleases(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
) {
  const { data, error } = await adminClient
    .from('desktop_releases')
    .select('*, update_channels(channel_id, name)')
    .order('created_at', { ascending: false });

  if (error) throw error;

  return {
    releases: (data ?? []).map((r) => ({
      id: r.id,
      channelId: r.channel_id,
      channelIdText: r.update_channels?.channel_id ?? 'unknown',
      version: r.version,
      platform: r.platform,
      architecture: r.architecture,
      minSupportedVersion: r.min_supported_version ?? undefined,
      isMandatory: r.is_mandatory,
      rolloutPercentage: r.rollout_percentage,
      releaseNotes: r.release_notes ?? undefined,
      isRollbackCompatible: r.is_rollback_compatible,
      createdAt: r.created_at,
    })),
  };
}

/**
 * Seed development release data.
 * Only callable via trusted server code with service_role.
 * These are DEVELOPMENT FIXTURES ONLY.
 */
export async function seedDevReleases(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
) {
  // Create channels
  const channels = [
    { channel_id: 'stable', name: 'Stable', description: 'Stable release channel' },
    { channel_id: 'beta', name: 'Beta', description: 'Beta release channel' },
  ];

  for (const ch of channels) {
    await adminClient
      .from('update_channels')
      .upsert(ch, { onConflict: 'channel_id' });
  }

  // Get channel IDs
  const { data: stableChannel } = await adminClient
    .from('update_channels')
    .select('id')
    .eq('channel_id', 'stable')
    .single();

  const { data: betaChannel } = await adminClient
    .from('update_channels')
    .select('id')
    .eq('channel_id', 'beta')
    .single();

  if (!stableChannel || !betaChannel) throw new Error('Failed to create channels');

  // Create releases
  const releases = [
    {
      channel_id: stableChannel.id,
      version: '1.0.0',
      platform: 'windows',
      architecture: 'x64',
      min_supported_version: '0.9.0',
      is_mandatory: false,
      rollout_percentage: 100,
      release_notes: 'Initial stable release',
      is_rollback_compatible: true,
    },
    {
      channel_id: stableChannel.id,
      version: '1.0.0',
      platform: 'macos',
      architecture: 'x64',
      min_supported_version: '0.9.0',
      is_mandatory: false,
      rollout_percentage: 100,
      release_notes: 'Initial stable release',
      is_rollback_compatible: true,
    },
    {
      channel_id: stableChannel.id,
      version: '1.0.0',
      platform: 'linux',
      architecture: 'x64',
      min_supported_version: '0.9.0',
      is_mandatory: false,
      rollout_percentage: 100,
      release_notes: 'Initial stable release',
      is_rollback_compatible: true,
    },
    {
      channel_id: betaChannel.id,
      version: '1.1.0-beta.1',
      platform: 'windows',
      architecture: 'x64',
      min_supported_version: '0.9.0',
      is_mandatory: false,
      rollout_percentage: 50,
      release_notes: 'Beta release with new features',
      is_rollback_compatible: true,
    },
  ];

  for (const rel of releases) {
    await adminClient.from('desktop_releases').upsert(rel, {
      onConflict: 'channel_id, platform, architecture, version',
    });
  }

  return { seeded: releases.length };
}

/**
 * Revoke a release (admin operation).
 * Revoked releases are excluded from update checks.
 */
export async function revokeRelease(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  releaseId: string,
): Promise<{ revoked: boolean }> {
  const { error } = await adminClient
    .from('desktop_releases')
    .update({ is_revoked: true })
    .eq('id', releaseId);

  if (error) throw error;

  return { revoked: true };
}

/**
 * Unrevoke a release (admin operation).
 */
export async function unrevokeRelease(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  releaseId: string,
): Promise<{ unrevoked: boolean }> {
  const { error } = await adminClient
    .from('desktop_releases')
    .update({ is_revoked: false })
    .eq('id', releaseId);

  if (error) throw error;

  return { unrevoked: true };
}

