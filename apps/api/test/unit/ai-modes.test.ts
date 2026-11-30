import { describe, expect, it, vi } from 'vitest';
import { validateAccountAiModes, updateAccountAiModes, getAccountAiModes } from '../../src/modules/account/ai-modes.service.js';

describe('validateAccountAiModes', () => {
  it('allows credits only', () => {
    expect(validateAccountAiModes({ subscription: false, credits: true, byok: false, local: false }, false)).toEqual({ valid: true });
  });

  it('allows credits plus BYOK', () => {
    expect(validateAccountAiModes({ subscription: false, credits: true, byok: true, local: false }, false)).toEqual({ valid: true });
  });

  it('allows BYOK plus local', () => {
    expect(validateAccountAiModes({ subscription: false, credits: false, byok: true, local: true }, false)).toEqual({ valid: true });
  });

  it('rejects all three non-subscription modes', () => {
    const result = validateAccountAiModes({ subscription: false, credits: true, byok: true, local: true }, false);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.code).toBe('TOO_MANY_MODES');
  });

  it('rejects subscription combined with another mode', () => {
    const result = validateAccountAiModes({ subscription: true, credits: true, byok: false, local: false }, true);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.code).toBe('SUBSCRIPTION_MODE_CONFLICT');
  });

  it('rejects subscription mode without active subscription', () => {
    const result = validateAccountAiModes({ subscription: true, credits: false, byok: false, local: false }, false);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.code).toBe('SUBSCRIPTION_NOT_ACTIVE');
  });
});

function mockSubscriptionAdmin(subscription: unknown) {
  return {
    from: vi.fn((table: string) => {
      if (table === 'subscriptions') {
        const builder: any = {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          in: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: subscription, error: null }),
        };
        return builder;
      }
      if (table === 'account_ai_modes') {
        return {
          upsert: vi.fn().mockReturnThis(),
          select: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({ data: {}, error: null }),
        };
      }
      return {};
    }),
  };
}

describe('subscription expiry', () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const future = new Date(Date.now() + 60_000_000).toISOString();

  it('rejects subscription mode when the period has ended', async () => {
    const admin = mockSubscriptionAdmin({ status: 'active', current_period_end: past });
    const result = await updateAccountAiModes(admin as any, 'user-1', { subscription: true, credits: false, byok: false, local: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.conflict.code).toBe('SUBSCRIPTION_NOT_ACTIVE');
  });

  it('forces subscription off on read when the period has ended', async () => {
    const admin = {
      from: vi.fn((table: string) => {
        if (table === 'subscriptions') {
          return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { status: 'active', current_period_end: past }, error: null }) };
        }
        return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { subscription_enabled: true, credits_enabled: true, byok_enabled: false, local_enabled: false }, error: null }) };
      }),
    };
    const modes = await getAccountAiModes(admin as any, 'user-1');
    expect(modes.subscription).toBe(false);
    expect(modes.credits).toBe(true);
  });

  it('keeps subscription on while the period is valid', async () => {
    const admin = mockSubscriptionAdmin({ status: 'active', current_period_end: future });
    const result = await updateAccountAiModes(admin as any, 'user-1', { subscription: true, credits: false, byok: false, local: false });
    expect(result.ok).toBe(true);
  });
});
