import { z } from 'zod';

export const EnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  API_BASE_URL: z.string().url().default('http://localhost:3000'),
  API_VERSION: z.string().default('v1'),
  REQUEST_ID_HEADER: z.string().default('X-Request-Id'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:3000'),
  // Optional allowlist for post-checkout browser redirects. When set, success
  // and cancel URLs must originate from one of these VEYRA-owned origins.
  CHECKOUT_REDIRECT_ORIGINS: z.string().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  // Production network / runtime settings
  // Only enable behind a reverse proxy you control (Render). Otherwise
  // X-Forwarded-For is ignored so clients cannot spoof their rate-limit key.
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  RATE_LIMIT_ENABLED: z.enum(['true', 'false']).default('true'),
  RATE_LIMIT_STORE: z.enum(['memory']).default('memory'),
  API_BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(1048576),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  READINESS_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  READINESS_CHECK_DB: z.enum(['true', 'false']).default('false'),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),

  // Owner / founder provisioning. Server-side only. When set, the API verifies
  // this exact Supabase Auth user, requires a verified email, ensures a profile,
  // and grants the single `owner` role idempotently. Never accepted from a
  // client registration form.
  OWNER_EMAIL: z.string().email().optional(),

  // Supabase (optional until Phase 2)
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  DATABASE_URL: z.string().optional(),

  // Payments (Paystack)
  PAYMENT_PROVIDER: z.enum(['mock', 'paystack']).default('mock'),
  PAYSTACK_SECRET_KEY: z.string().optional(),
  PAYSTACK_PUBLIC_KEY: z.string().optional(),
  PAYSTACK_WEBHOOK_SECRET: z.string().optional(),
  PAYMENTS_MODE: z.enum(['test', 'live']).default('test'),
  PAYMENTS_LIVE_ENABLED: z.enum(['true', 'false']).default('false'),

  // OAuth (Google / GitHub)
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  OAUTH_REDIRECT_BASE_URL: z.string().url().optional(),
  // Canonical public Website origin used for auth email redirects and the
  // OAuth callback. Must also appear in ALLOWED_ORIGINS.
  WEBSITE_URL: z.string().url().optional(),

  // Email (mock until provider configured)
  EMAIL_PROVIDER: z.enum(['mock', 'smtp']).default('mock'),

  // Storage (mock until provider configured)
  STORAGE_PROVIDER: z.enum(['mock', 'r2']).default('mock'),

  // Update signing (Phase 9)
  UPDATE_SIGNING_KEY: z.string().optional(),

  // Signs offline entitlement snapshots. Must be configured in production.
  ENTITLEMENT_SIGNING_KEY: z.string().min(16).optional(),

  // Signs OAuth state so callbacks cannot be forged. Required in production.
  OAUTH_STATE_SECRET: z.string().min(16).optional(),
});

export type Env = z.infer<typeof EnvSchema>;

let cachedEnv: Env | null = null;

/**
 * Validate and load environment variables at startup.
 * Throws a clear, actionable error if required variables are missing or invalid.
 * Never returns secrets to callers beyond what Env exposes.
 */
export function loadEnv(): Env {
  if (cachedEnv) return cachedEnv;

  const input = { ...process.env };
  const result = EnvSchema.safeParse(input);

  if (!result.success) {
    const missing = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('\n  - ');
    throw new Error(
      `[veyra-platform] Invalid environment configuration:\n  - ${missing}\n\n` +
        'Copy .env.example to .env and fill in the required values. ' +
        'Never commit .env or paste production secrets into source code.',
    );
  }

  if (result.data.NODE_ENV === 'production') {
    if (result.data.PAYMENT_PROVIDER === 'mock') {
      throw new Error(
        '[veyra-platform] PAYMENT_PROVIDER=mock is not allowed in production. ' +
          'Configure a verified payment provider before enabling production subscriptions.',
      );
    }

    const required = [
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'OWNER_EMAIL',
      'ENTITLEMENT_SIGNING_KEY',
      'OAUTH_STATE_SECRET',
      'WEBSITE_URL',
    ] as const;
    const missing = required.filter((key) => !result.data[key]);
    if (missing.length > 0) {
      throw new Error(
        `[veyra-platform] Production is missing required configuration: ${missing.join(', ')}. ` +
          'Set these server-side variables before starting the service.',
      );
    }

    const origins = result.data.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim());
    if (origins.includes('*')) {
      throw new Error(
        '[veyra-platform] ALLOWED_ORIGINS=* is not allowed in production. ' +
          'Configure an explicit VEYRA origin allowlist.',
      );
    }

    const websiteUrl = result.data.WEBSITE_URL;
    if (!websiteUrl) {
      throw new Error('[veyra-platform] WEBSITE_URL is required in production.');
    }
    const website = new URL(websiteUrl);
    if (website.protocol !== 'https:') {
      throw new Error('[veyra-platform] WEBSITE_URL must use HTTPS in production.');
    }
    if (!origins.includes(website.origin)) {
      throw new Error(
        '[veyra-platform] WEBSITE_URL origin must be listed in ALLOWED_ORIGINS.',
      );
    }

    if (result.data.PAYMENT_PROVIDER === 'paystack') {
      if (!result.data.PAYSTACK_SECRET_KEY || !result.data.PAYSTACK_WEBHOOK_SECRET) {
        throw new Error(
          '[veyra-platform] Production Paystack requires PAYSTACK_SECRET_KEY and PAYSTACK_WEBHOOK_SECRET.',
        );
      }
      if (result.data.PAYMENTS_MODE === 'live' && result.data.PAYMENTS_LIVE_ENABLED !== 'true') {
        throw new Error(
          '[veyra-platform] PAYMENTS_MODE=live requires PAYMENTS_LIVE_ENABLED=true.',
        );
      }
    }
  }

  cachedEnv = result.data;
  return cachedEnv;
}

export function getEnv(): Env {
  if (!cachedEnv) {
    throw new Error(
      '[veyra-platform] Environment has not been loaded. Call loadEnv() at startup before accessing config.',
    );
  }
  return cachedEnv;
}

/**
 * Reset the cached environment. Test-only helper so each test can load a fresh
 * environment via loadEnv().
 */
export function resetEnv(): void {
  cachedEnv = null;
}

export function isProduction(): boolean {
  return getEnv().NODE_ENV === 'production';
}

export function isDevelopment(): boolean {
  return getEnv().NODE_ENV === 'development';
}

export function isTest(): boolean {
  return getEnv().NODE_ENV === 'test';
}
