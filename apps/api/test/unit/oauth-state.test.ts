import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createOAuthState, verifyOAuthState } from '../../src/modules/auth/oauth-state.js';

const originalEnv = { ...process.env };

describe('signed OAuth state', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.NODE_ENV = 'test';
    process.env.OAUTH_STATE_SECRET = 'test-oauth-state-secret-with-length';
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('accepts a freshly created state for the same provider', () => {
    const state = createOAuthState('google');
    expect(state.split('.')).toHaveLength(2);
    expect(verifyOAuthState(state, 'google')).toBe(true);
  });

  it('rejects a state presented for a different provider', () => {
    const state = createOAuthState('google');
    expect(verifyOAuthState(state, 'github')).toBe(false);
  });

  it('rejects a tampered signature', () => {
    const state = createOAuthState('google');
    const [payload, signature] = state.split('.');
    const tamperedSignature = signature === 'a' ? 'b' : 'a';
    expect(verifyOAuthState(`${payload}.${tamperedSignature}`, 'google')).toBe(false);
  });

  it('rejects an expired state', () => {
    const state = createOAuthState('google');
    const [encoded, signature] = state.split('.');
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    payload.expiresAt = Date.now() - 1000;
    const expired = Buffer.from(JSON.stringify(payload)).toString('base64url');
    expect(verifyOAuthState(`${expired}.${signature}`, 'google')).toBe(false);
  });

  it('rejects malformed state', () => {
    expect(verifyOAuthState('garbage', 'google')).toBe(false);
    expect(verifyOAuthState('a.b.c', 'google')).toBe(false);
  });
});
