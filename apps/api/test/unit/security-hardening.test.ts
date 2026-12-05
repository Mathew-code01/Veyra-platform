import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fastify from 'fastify';
import jwt from 'jsonwebtoken';
import installErrorHandler from '../../src/middleware/error-handler.ts';
import { buildApp } from '../../src/app.ts';
import { loadEnv, resetEnv } from '../../src/config/env.ts';
import { verifyEntitlementSnapshot } from '../../src/modules/entitlements/entitlements.service.ts';

const originalEnv = { ...process.env };

describe('production error responses', () => {
  it('does not expose internal error messages in production', async () => {
    const app = fastify();
    installErrorHandler(app, { isProduction: true });
    app.get('/boom', async () => {
      throw new Error('secret sql detail: password=hidden');
    });

    const response = await app.inject({ method: 'GET', url: '/boom' });
    expect(response.statusCode).toBe(500);
    const body = response.json() as { error: { code: string; message: string } };
    expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(body.error.message).toBe('An unexpected error occurred.');
    expect(JSON.stringify(body)).not.toContain('secret sql detail');
    expect(JSON.stringify(body)).not.toContain('password=hidden');
    await app.close();
  });

  it('keeps explicit 4xx messages informative', async () => {
    const app = fastify();
    installErrorHandler(app, { isProduction: true });
    app.get('/bad', async () => {
      const error = Object.assign(new Error('Invalid query parameter'), {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      });
      throw error;
    });

    const response = await app.inject({ method: 'GET', url: '/bad' });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toBe('Invalid query parameter');
    await app.close();
  });
});

describe('entitlement snapshot signing', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.NODE_ENV = 'test';
    delete process.env.ENTITLEMENT_SIGNING_KEY;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('rejects snapshots signed with the old publicly known fallback key', () => {
    const forged = jwt.sign(
      {
        userId: 'attacker',
        entitlements: [{ capability: 'liveInterview', entitled: true }],
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      'dev-signing-key-do-not-use-in-production',
      { algorithm: 'HS256' },
    );

    expect(verifyEntitlementSnapshot(forged).valid).toBe(false);
  });
});

describe('root health and request-id validation', () => {
  beforeEach(() => {
    resetEnv();
    process.env = { ...originalEnv };
    process.env.NODE_ENV = 'test';
    process.env.PORT = '3014';
    loadEnv();
  });

  afterEach(() => {
    process.env = originalEnv;
    resetEnv();
  });

  it('exposes /health and /ready at the root', async () => {
    const app = await buildApp();
    try {
      for (const url of ['/health', '/ready']) {
        const response = await app.inject({ method: 'GET', url });
        expect(response.statusCode).toBe(200);
        expect(response.json().ok).toBe(true);
      }
    } finally {
      await app.close();
    }
  });

  it('replaces unsafe client-supplied request IDs', async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { 'x-request-id': 'bad id with spaces' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().requestId).not.toBe('bad id with spaces');
    } finally {
      await app.close();
    }
  });
});
