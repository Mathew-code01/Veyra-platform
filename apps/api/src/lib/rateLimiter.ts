// ============================================================================
// FILE: apps/api/src/lib/rateLimiter.ts
//
// Central request rate limiting.
//
// - In-memory store is the safe development/default fallback.
// - Proxy headers are only trusted when explicitly configured, so clients
//   cannot bypass limits by spoofing X-Forwarded-For.
// - Limits can be keyed by IP (unauthenticated) or by a hash of the bearer
//   token (authenticated requests) without logging or storing the token.
// - Production warns clearly that the in-memory store is per-process; use a
//   single instance or configure an external/distributed store before scaling.
// ============================================================================

import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { getLogger } from './logger.ts';

export interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface RateLimitStore {
  get(key: string): RateLimitEntry | undefined;
  set(key: string, entry: RateLimitEntry): void;
  cleanup(now: number): void;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, RateLimitEntry>();

  get(key: string): RateLimitEntry | undefined {
    return this.entries.get(key);
  }

  set(key: string, entry: RateLimitEntry): void {
    this.entries.set(key, entry);
  }

  cleanup(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= now) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

export type RateLimitKeyBy = 'ip' | 'token';

export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  keyBy: RateLimitKeyBy;
  enabled: boolean;
}

interface RuntimeConfig {
  trustProxy: boolean;
  store: RateLimitStore;
}

const DEFAULT_CONFIG: RateLimitConfig = {
  windowMs: 15 * 60 * 1000,
  maxRequests: 100,
  keyPrefix: 'default',
  keyBy: 'ip',
  enabled: true,
};

const memoryStore = new MemoryRateLimitStore();
let runtime: RuntimeConfig = { trustProxy: false, store: memoryStore };

/**
 * Configure rate-limit behaviour at startup. Trust proxy headers only when the
 * service is genuinely deployed behind a trusted reverse proxy (Render).
 */
export function configureRateLimits(options: {
  trustProxy?: boolean;
  store?: RateLimitStore;
  isProduction?: boolean;
}): void {
  runtime = {
    trustProxy: options.trustProxy ?? false,
    store: options.store ?? memoryStore,
  };

  if (options.isProduction && options.store === undefined) {
    getLogger().warn(
      'Rate limiting uses the in-memory store: limits are per-process. ' +
        'Use one Render instance or provide a distributed store before scaling horizontally.',
    );
  }

  if (runtime.trustProxy) {
    getLogger().warn(
      'TRUST_PROXY is enabled: forwarded IP headers are accepted. ' +
        'Only enable this behind a reverse proxy you control.',
    );
  }
}

function isValidIp(ip: string): boolean {
  const ipv4 = /^(\d{1,3}\.){3}\d{1,3}$/;
  const ipv6 = /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/;
  if (!ipv4.test(ip) && !ipv6.test(ip)) return false;
  if (ipv4.test(ip)) {
    return ip.split('.').every((part) => Number(part) >= 0 && Number(part) <= 255);
  }
  return true;
}

/**
 * Resolve the client IP. Forwarded headers are ignored unless the operator has
 * explicitly enabled TRUST_PROXY, which prevents header spoofing by clients.
 */
export function getClientIp(request: FastifyRequest): string {
  if (runtime.trustProxy) {
    const forwarded = request.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      const candidate = forwarded.split(',')[0]?.trim();
      if (candidate && isValidIp(candidate)) return candidate;
    }

    const realIp = request.headers['x-real-ip'];
    if (typeof realIp === 'string' && isValidIp(realIp.trim())) {
      return realIp.trim();
    }
  }

  return request.ip ?? 'unknown';
}

function tokenIdentifier(request: FastifyRequest): string {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) return `ip:${getClientIp(request)}`;

  const token = header.substring(7).trim();
  if (!token) return `ip:${getClientIp(request)}`;

  // Stable, non-reversible identifier: never log or persist the token itself.
  const digest = createHash('sha256').update(token).digest('hex').slice(0, 24);
  return `token:${digest}`;
}

function setRateLimitHeaders(
  reply: FastifyReply,
  limit: number,
  remaining: number,
  resetAt: number,
): void {
  reply.header('X-RateLimit-Limit', String(limit));
  reply.header('X-RateLimit-Remaining', String(Math.max(0, remaining)));
  reply.header('X-RateLimit-Reset', String(Math.ceil(resetAt / 1000)));
}

export function createRateLimiter(overrides: Partial<RateLimitConfig> = {}) {
  const config: RateLimitConfig = { ...DEFAULT_CONFIG, ...overrides };

  return async function rateLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    if (!config.enabled) {
      reply.header('X-RateLimit-Limit', String(config.maxRequests));
      reply.header('X-RateLimit-Remaining', String(config.maxRequests));
      return;
    }

    const identifier =
      config.keyBy === 'token' ? tokenIdentifier(request) : `ip:${getClientIp(request)}`;
    const now = Date.now();
    const windowStart = now - (now % config.windowMs);
    const key = `${config.keyPrefix}:${identifier}:${windowStart}`;
    const resetAt = windowStart + config.windowMs;

    const store = runtime.store;
    const entry = store.get(key);

    if (!entry || entry.resetAt <= now) {
      store.set(key, { count: 1, resetAt });
      setRateLimitHeaders(reply, config.maxRequests, config.maxRequests - 1, resetAt);
      return;
    }

    if (entry.count >= config.maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      reply.header('Retry-After', String(retryAfter));
      setRateLimitHeaders(reply, config.maxRequests, 0, entry.resetAt);
      return reply.status(429).send({
        ok: false,
        requestId: request.id ?? 'unknown',
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please try again later.',
          status: 429,
          retryAfter,
        },
      });
    }

    entry.count += 1;
    store.set(key, entry);
    setRateLimitHeaders(reply, config.maxRequests, config.maxRequests - entry.count, entry.resetAt);
  };
}

/** Pre-configured limiters. Thresholds are overridable at construction time. */
export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: 'auth',
  keyBy: 'ip',
});

export const registerRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: 'register',
  keyBy: 'ip',
});

export const passwordRecoveryRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 3,
  keyPrefix: 'password-recovery',
  keyBy: 'ip',
});

export const oauthRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'oauth',
  keyBy: 'ip',
});

export const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  keyPrefix: 'api',
  keyBy: 'token',
});

export const checkoutRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  keyPrefix: 'checkout',
  keyBy: 'token',
});

export const creditPurchaseRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  keyPrefix: 'credit-purchase',
  keyBy: 'token',
});

export const subscriptionRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
  keyPrefix: 'subscription',
  keyBy: 'token',
});

export const paymentStatusRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'payment-status',
  keyBy: 'token',
});

export const webhookRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  keyPrefix: 'webhook',
  keyBy: 'ip',
});

export const adminRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'admin',
  keyBy: 'token',
});

export const aiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'ai',
  keyBy: 'token',
});

export const searchRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'search',
  keyBy: 'token',
});

export const documentRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'document',
  keyBy: 'token',
});

// Cleanup timer must not keep the process alive on shutdown.
const cleanupTimer = setInterval(() => runtime.store.cleanup(Date.now()), 5 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

/** Test helper: clear all in-memory counters. */
export function clearRateLimits(): void {
  memoryStore.clear();
}

/** Test helper: get the current store (useful for distributed-store tests). */
export function getRateLimitStore(): RateLimitStore {
  return runtime.store;
}
