import type { FastifyInstance } from 'fastify';
import {
  adminRateLimiter,
  aiRateLimiter,
  apiRateLimiter,
  authRateLimiter,
  checkoutRateLimiter,
  documentRateLimiter,
  paymentStatusRateLimiter,
  searchRateLimiter,
  subscriptionRateLimiter,
  webhookRateLimiter,
} from '../lib/rateLimiter.ts';

/**
 * Central rate-limit policy.
 *
 * Auth routes already carry their own dedicated limiters, and health checks
 * must never be throttled by Render. Everything else is assigned a limiter
 * according to its risk profile.
 */
function pathname(url: string): string {
  const index = url.indexOf('?');
  return index === -1 ? url : url.slice(0, index);
}

export function selectRateLimiter(url: string, method: string, hasSearch: boolean) {
  const path = pathname(url);

  if (path.startsWith('/api/v1/payments/webhook')) return webhookRateLimiter;
  if (path.startsWith('/api/v1/auth/desktop')) return authRateLimiter;
  if (path.startsWith('/api/v1/payments/status')) return paymentStatusRateLimiter;
  if (path.startsWith('/api/v1/payments') && method !== 'GET') return checkoutRateLimiter;
  if (path.startsWith('/api/v1/subscriptions') && method !== 'GET') return subscriptionRateLimiter;
  if (path.startsWith('/api/v1/admin') || path.includes('/account/admin')) return adminRateLimiter;
  if (path.startsWith('/api/v1/ai') && method !== 'GET') return aiRateLimiter;
  if (path.startsWith('/api/v1/documents')) return documentRateLimiter;
  if (method === 'GET' && hasSearch) return searchRateLimiter;

  return apiRateLimiter;
}

function isExempt(url: string, method: string): boolean {
  const path = pathname(url);
  if (method === 'OPTIONS') return true;
  if (path === '/health' || path === '/ready' || path === '/version') return true;
  if (/^\/api\/v1\/(health|ready|version)$/.test(path)) return true;
  // Auth routes have their own dedicated limiters, except Desktop handoff
  // routes whose previous @fastify/rate-limit config is no longer active.
  if (path.startsWith('/api/v1/auth') && !path.startsWith('/api/v1/auth/desktop')) return true;
  return false;
}

export function installRateLimits(fastify: FastifyInstance): void {
  // Route-level suites should not be throttled by shared counters; the limiter
  // itself is covered by dedicated unit tests.
  if (process.env.NODE_ENV === 'test') return;

  fastify.addHook('onRequest', async (request, reply) => {
    if (isExempt(request.url, request.method)) return;

    const query = request.query as Record<string, unknown> | undefined;
    const hasSearch = Boolean(
      query && (query.search || query.q || query.email || query.userId || query.reference),
    );

    await selectRateLimiter(request.url, request.method, hasSearch)(request, reply);
  });
}

export default installRateLimits;
