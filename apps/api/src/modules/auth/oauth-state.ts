import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Stateless, signed OAuth state.
 *
 * The website also stores the state in a cookie, but the Platform must not
 * trust an unauthenticated callback that supplies an arbitrary state. The
 * signature binds the state to a provider and a short expiry window and can be
 * verified across Render instances without shared storage.
 */

let ephemeralSecret: string | null = null;

function stateSecret(): string {
  const configured = process.env.OAUTH_STATE_SECRET;
  if (configured && configured.length >= 16) return configured;

  if (process.env.NODE_ENV === 'production') {
    throw new Error('OAUTH_STATE_SECRET is required in production (minimum 16 characters).');
  }

  if (!ephemeralSecret) ephemeralSecret = randomBytes(32).toString('hex');
  return ephemeralSecret;
}

interface OAuthStatePayload {
  provider: string;
  expiresAt: number;
  nonce: string;
}

export function createOAuthState(provider: string): string {
  const payload: OAuthStatePayload = {
    provider,
    expiresAt: Date.now() + 10 * 60 * 1000,
    nonce: randomBytes(16).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', stateSecret()).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifyOAuthState(state: string, provider: string): boolean {
  try {
    const [encoded, signature, ...rest] = state.split('.');
    if (!encoded || !signature || rest.length > 0) return false;

    const expected = createHmac('sha256', stateSecret()).update(encoded).digest('base64url');
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;

    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as OAuthStatePayload;
    if (payload.provider !== provider) return false;
    if (!Number.isFinite(payload.expiresAt) || payload.expiresAt <= Date.now()) return false;

    return true;
  } catch {
    return false;
  }
}
