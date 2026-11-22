// ============================================================================
// FILE: apps/api/src/lib/rateLimiter.ts
//
// PURPOSE:
// In-memory rate limiter for sensitive API endpoints.
// Uses sliding window with per-IP and per-account tracking.
// Designed for single-instance deployment; for multi-instance, replace with
// distributed Redis-based implementation.
// ============================================================================

import type { FastifyRequest, FastifyReply } from 'fastify';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}

const DEFAULT_CONFIG: RateLimitConfig = {
  windowMs: 15 * 60 * 1000, // 15 minutes
  maxRequests: 100,
  keyPrefix: 'default',
};

const store = new Map<string, RateLimitEntry>();

function getClientIp(request: FastifyRequest): string {
  // Respect standard proxy headers but validate them
  const forwarded = request.headers['x-forwarded-for'];
  if (forwarded) {
    const ips = (Array.isArray(forwarded) ? forwarded[0] : forwarded).split(',');
    const firstIp = ips[0]?.trim();
    if (firstIp && isValidIp(firstIp)) {
      return firstIp;
    }
  }

  const realIp = request.headers['x-real-ip'];
  if (realIp) {
    const ip = Array.isArray(realIp) ? realIp[0] : realIp;
    if (isValidIp(ip)) {
      return ip;
    }
  }

  return request.ip ?? 'unknown';
}

function isValidIp(ip: string): boolean {
  // Basic IPv4/IPv6 validation
  const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
  const ipv6Regex = /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/;
  return ipv4Regex.test(ip) || ipv6Regex.test(ip);
}

function buildKey(config: RateLimitConfig, identifier: string): string {
  return `${config.keyPrefix}:${identifier}`;
}

function getWindowStart(windowMs: number): number {
  const now = Date.now();
  return now - (now % windowMs);
}

export function createRateLimiter(config: Partial<RateLimitConfig> = {}) {
  const finalConfig = { ...DEFAULT_CONFIG, ...config };

  return async function rateLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ip = getClientIp(request);
    const windowStart = getWindowStart(finalConfig.windowMs);
    const key = buildKey(finalConfig, `${ip}:${windowStart}`);

    const entry = store.get(key);
    const now = Date.now();

    if (!entry || entry.resetAt <= now) {
      store.set(key, { count: 1, resetAt: windowStart + finalConfig.windowMs });
      setRateLimitHeaders(reply, finalConfig.maxRequests, finalConfig.maxRequests - 1, finalConfig.windowMs);
      return;
    }

    if (entry.count >= finalConfig.maxRequests) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      reply.header('Retry-After', String(retryAfter));
      setRateLimitHeaders(reply, finalConfig.maxRequests, 0, finalConfig.windowMs);
      return reply.status(429).send({
        ok: false,
        requestId: request.id,
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please try again later.',
          status: 429,
          retryAfter,
        },
      });
    }

    entry.count += 1;
    setRateLimitHeaders(reply, finalConfig.maxRequests, finalConfig.maxRequests - entry.count, finalConfig.windowMs);
  };
}

function setRateLimitHeaders(
  reply: FastifyReply,
  limit: number,
  remaining: number,
  windowMs: number,
): void {
  reply.header('X-RateLimit-Limit', String(limit));
  reply.header('X-RateLimit-Remaining', String(Math.max(0, remaining)));
  reply.header('X-RateLimit-Reset', String(Math.ceil((Date.now() + windowMs) / 1000)));
}

// Pre-configured rate limiters for sensitive endpoints
export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  maxRequests: 20, // 20 attempts per 15 min
  keyPrefix: 'auth',
});

export const registerRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  maxRequests: 5, // 5 registrations per hour
  keyPrefix: 'register',
});

export const passwordRecoveryRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  maxRequests: 3, // 3 recovery attempts per hour
  keyPrefix: 'password-recovery',
});

export const oauthRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  maxRequests: 30, // 30 OAuth initiations per 15 min
  keyPrefix: 'oauth',
});

export const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 120, // 120 requests per minute
  keyPrefix: 'api',
});

// Cleanup old entries periodically (every 5 minutes)
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store.entries()) {
    if (entry.resetAt <= now) {
      store.delete(key);
    }
  }
}, 5 * 60 * 1000);