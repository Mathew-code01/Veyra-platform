# Veyra Platform — Release and Updater

## Overview

Veyra Platform provides release metadata and authorized download metadata for desktop automatic updates. Installer packages live outside the API deployment filesystem: initially on GitHub Releases (free-first public distribution with `release-manifest.json` and `electron-updater` YAML metadata), with optional migration to Cloudflare R2 object storage and platform-authorized downloads once configured.

Note: Public desktop installation and updates do not require a paid account or platform authentication. Platform `/api/v1/releases/*` endpoints are available for authenticated desktop clients, staged rollouts, and admin release revocation.

## Release Channels

| Channel | Description |
|---------|-------------|
| stable | Stable releases for production use |
| beta | Beta releases for testing |

## Release Metadata

Each release includes:
- Version number
- Platform (windows, macos, linux)
- Architecture (x64, arm64)
- Minimum supported version
- Mandatory update indicator
- Rollout percentage
- Release notes
- Rollback compatibility
- Release assets with SHA-256 hashes and signed metadata

## Release Assets

Each release includes package assets with:
- Package URL (authorized download reference)
- SHA-256 cryptographic hash
- Package size
- Signed metadata
- Signature

## API Endpoints

| Endpoint | Method | Description | Auth Required |
|----------|--------|-------------|---------------|
| `/api/v1/releases/check` | POST | Check for compatible update | Yes |
| `/api/v1/releases/channels` | GET | List release channels | Yes |
| `/api/v1/releases` | GET | List all releases (admin) | Yes |
| `/api/v1/releases/:id/revoke` | POST | Revoke release (admin) | Yes |
| `/api/v1/releases/:id/unrevoke` | POST | Unrevoke release (admin) | Yes |

## Desktop Update Flow

1. Desktop queries `POST /api/v1/releases/check` with platform, architecture, current version, and channel
2. Platform returns latest compatible release with package URL, hash, and signed metadata
3. Desktop verifies package hash and signed metadata
4. Desktop applies update (must not interrupt active interview)

## Security

- Release metadata is signed to prevent tampering
- Package integrity verified via SHA-256 hash
- Desktop must not trust arbitrary version strings or URLs
- Revoked releases excluded from update checks
- Staged rollout supported via rollout percentage

## SDK

The Veyra Platform SDK provides methods for all release endpoints:
- `checkForUpdate(body)`
- `listReleaseChannels()`
- `listReleases()`

## Object Storage

Installer packages are stored in object storage (Cloudflare R2 or equivalent, S3-compatible). The platform provides authorized download references, not direct public URLs.

Object storage configuration:
- `STORAGE_PROVIDER` - `mock` or `r2`
- `R2_ACCOUNT_ID` - Cloudflare R2 account ID
- `R2_ACCESS_KEY_ID` - R2 access key ID
- `R2_SECRET_ACCESS_KEY` - R2 secret access key (server-only)
- `R2_BUCKET` - R2 bucket name

## Code Signing

Windows and macOS code-signing requirements:
- Windows: Authenticode signature required for installer
- macOS: Notarization required for macOS installer
- Unsigned installers do not provide production-grade update authenticity
