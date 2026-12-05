import { describe, it, expect, beforeEach } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  clearRateLimits,
  configureRateLimits,
  createRateLimiter,
  getClientIp,
  MemoryRateLimitStore,
  type RateLimitStore,
} from '../../src/lib/rateLimiter.js';

function fakeRequest(headers: Record<string, unknown> = {}, ip = '10.0.0.1'): FastifyRequest {
  return { id: 'req-test', headers, ip, method: 'POST', url: '/api/v1/test' } as unknown as FastifyRequest;
}

function fakeReply() {
  const state = { statusCode: 200, body: undefined as unknown, headers: {} as Record<string, string> };
  const reply = {
    header(key: string, value: string) {
      state.headers[key] = value;
      return reply;
    },
    status(code: number) {
      state.statusCode = code;
      return reply;
    },
    send(body: unknown) {
      state.body = body;
      return reply;
    },
  };
  return { reply: reply as unknown as FastifyReply, state };
}

class DistributedStore implements RateLimitStore {
  private readonly entries = new Map<string, { count: number; resetAt: number }>();
  get(key: string) {
    return this.entries.get(key);
  }
  set(key: string, entry: { count: number; resetAt: number }) {
    this.entries.set(key, entry);
  }
  cleanup(now: number) {
    for (const [key, entry] of this.entries) if (entry.resetAt <= now) this.entries.delete(key);
  }
}

describe('central rate limiting', () => {
  beforeEach(() => {
    clearRateLimits();
    configureRateLimits({ trustProxy: false, store: new MemoryRateLimitStore() });
  });

  it('allows requests under the limit and throttles afterwards with Retry-After', async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'test-ip' });

    const first = fakeReply();
    await limiter(fakeRequest(), first.reply);
    expect(first.state.statusCode).toBe(200);
    expect(first.state.headers['X-RateLimit-Limit']).toBe('2');

    const second = fakeReply();
    await limiter(fakeRequest(), second.reply);
    expect(second.state.statusCode).toBe(200);

    const third = fakeReply();
    await limiter(fakeRequest(), third.reply);
    expect(third.state.statusCode).toBe(429);
    expect(third.state.headers['Retry-After']).toBeDefined();
    expect((third.state.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
  });

  it('ignores spoofed forwarded headers unless TRUST_PROXY is enabled', () => {
    const spoofed = { 'x-forwarded-for': '203.0.113.9', 'x-real-ip': '203.0.113.10' };

    expect(getClientIp(fakeRequest(spoofed, '10.0.0.1'))).toBe('10.0.0.1');

    configureRateLimits({ trustProxy: true, store: new MemoryRateLimitStore() });
    expect(getClientIp(fakeRequest(spoofed, '10.0.0.1'))).toBe('203.0.113.9');
  });

  it('rejects invalid forwarded IP values', () => {
    configureRateLimits({ trustProxy: true, store: new MemoryRateLimitStore() });
    expect(getClientIp(fakeRequest({ 'x-forwarded-for': 'not-an-ip' }, '10.0.0.1'))).toBe('10.0.0.1');
  });

  it('keys authenticated requests by token rather than shared IP', async () => {
    const limiter = createRateLimiter({
      windowMs: 60_000,
      maxRequests: 1,
      keyPrefix: 'test-token',
      keyBy: 'token',
    });

    await limiter(fakeRequest({ authorization: 'Bearer token-a' }, '10.0.0.1'), fakeReply().reply);
    const otherUser = fakeReply();
    await limiter(fakeRequest({ authorization: 'Bearer token-b' }, '10.0.0.1'), otherUser.reply);
    expect(otherUser.state.statusCode).toBe(200);

    const sameUser = fakeReply();
    await limiter(fakeRequest({ authorization: 'Bearer token-a' }, '10.0.0.1'), sameUser.reply);
    expect(sameUser.state.statusCode).toBe(429);
  });

  it('works with a supplied distributed store', async () => {
    const store = new DistributedStore();
    configureRateLimits({ trustProxy: false, store });

    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1, keyPrefix: 'distributed' });
    await limiter(fakeRequest(), fakeReply().reply);
    const throttled = fakeReply();
    await limiter(fakeRequest(), throttled.reply);

    expect(throttled.state.statusCode).toBe(429);
    // A second configuration sharing the same store keeps the same counters.
    configureRateLimits({ trustProxy: false, store });
    const stillThrottled = fakeReply();
    await limiter(fakeRequest(), stillThrottled.reply);
    expect(stillThrottled.state.statusCode).toBe(429);
  });

  it('can be disabled without throttling', async () => {
    const limiter = createRateLimiter({ maxRequests: 1, enabled: false, keyPrefix: 'disabled' });
    const first = fakeReply();
    const second = fakeReply();
    await limiter(fakeRequest(), first.reply);
    await limiter(fakeRequest(), second.reply);
    expect(first.state.statusCode).toBe(200);
    expect(second.state.statusCode).toBe(200);
  });
});
