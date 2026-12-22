import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { loadEnv, resetEnv } from '../../src/config/env.ts';

const originalEnv = { ...process.env };

describe('JSON body parsing', () => {
  beforeEach(() => {
    resetEnv();
    process.env = { ...originalEnv };
    process.env.NODE_ENV = 'test';
    process.env.PORT = '3016';
    loadEnv();
  });

  afterEach(() => {
    process.env = originalEnv;
    resetEnv();
  });

  it(
    'accepts an empty JSON body so logout can be called without a payload',
    async () => {
      const app = await buildApp();
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout',
          headers: { 'content-type': 'application/json' },
          payload: '',
        });

        // Reaches the route handler (auth check) instead of failing in JSON.parse.
        expect(response.statusCode).toBe(401);
        expect(response.json().error.code).toBe('UNAUTHORIZED');
      } finally {
        await app.close();
      }
    },
    60000,
  );

  it(
    'rejects malformed JSON with a 400 INVALID_JSON response',
    async () => {
      const app = await buildApp();
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: { 'content-type': 'application/json' },
          payload: '{not valid json',
        });

        expect(response.statusCode).toBe(400);
        const body = response.json() as { error: { code: string; message: string } };
        expect(body.error.code).toBe('INVALID_JSON');
        expect(body.error.message).toBe('Request body is not valid JSON.');
      } finally {
        await app.close();
      }
    },
    60000,
  );

  it(
    'rejects a JSON request with missing fields via validation, not a parse error',
    async () => {
      const app = await buildApp();
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: { 'content-type': 'application/json' },
          payload: '',
        });

        expect(response.statusCode).toBe(400);
        expect(response.json().error.code).toBe('VALIDATION_ERROR');
      } finally {
        await app.close();
      }
    },
    60000,
  );
});
