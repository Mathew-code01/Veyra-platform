import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  checkUsageEntitlement,
  recordCloudUsage,
  getUsageState,
  getModelMultiplierBps,
} from '../../src/modules/subscriptions/usage-metering.service.js';

describe('getModelMultiplierBps', () => {
  it('returns 10000 (1x) for undefined model', () => {
    expect(getModelMultiplierBps(null, undefined)).toBe(10_000);
  });

  it('returns 10000 (1x) for unknown model', () => {
    expect(getModelMultiplierBps({ 'model-a': 10_000 }, 'model-b')).toBe(10_000);
  });

  it('returns 20000 (2x) for premium model', () => {
    expect(getModelMultiplierBps({ 'premium-model': 20_000 }, 'premium-model')).toBe(20_000);
  });

  it('returns 10000 (1x) when multipliers is null', () => {
    expect(getModelMultiplierBps(null, 'any-model')).toBe(10_000);
  });
});

function makeChain(result: any, filterStatus?: string[]) {
  const chain: any = {
    maybeSingle: async () => {
      // Respect .in('status', [...]) filter
      if (filterStatus && result.data && result.data.status) {
        if (!filterStatus.includes(result.data.status)) {
          return { data: null, error: null };
        }
      }
      return result;
    },
  };
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = (...args: any[]) => {
    // Capture .in('status', [...]) filter
    if (args[0] === 'status' && Array.isArray(args[1])) {
      chain._statusFilter = args[1];
    }
    return chain;
  };
  return chain;
}

function makeUserClient(subscription: any, usage: any) {
  return {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === 'subscriptions') {
        return makeChain({ data: subscription, error: null }, ['active', 'trialing', 'grace_period']);
      }
      if (table === 'subscription_usage') {
        return makeChain({ data: usage, error: null });
      }
      return makeChain({ data: null, error: { code: 'PGRST116' } });
    }),
  };
}

describe('checkUsageEntitlement', () => {
  it('grants entitlement for active subscription with allowance', async () => {
    const client = makeUserClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{
          max_session_seconds: 600,
          included_usage_seconds: 3600,
          model_usage_multipliers: null,
        }],
      },
      { used_seconds: 100, sessions_count: 1 },
    );
    const result = await checkUsageEntitlement(client as any, 'user-1', 'standard-model');
    expect(result.entitled).toBe(true);
    expect(result.remainingSeconds).toBe(3500);
    expect(result.modelMultiplierBps).toBe(10_000);
  });

  it('denies entitlement when no subscription exists', async () => {
    const client = makeUserClient(null, null);
    const result = await checkUsageEntitlement(client as any, 'user-1');
    expect(result.entitled).toBe(false);
    expect(result.reason).toBe('No active cloud subscription');
  });

  it('denies entitlement when allowance exhausted', async () => {
    const client = makeUserClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{
          max_session_seconds: 600,
          included_usage_seconds: 100,
          model_usage_multipliers: null,
        }],
      },
      { used_seconds: 100, sessions_count: 1 },
    );
    const result = await checkUsageEntitlement(client as any, 'user-1', 'standard-model');
    expect(result.entitled).toBe(false);
    expect(result.reason).toContain('exhausted');
    expect(result.remainingSeconds).toBe(0);
  });

  it('applies model multiplier to required seconds', async () => {
    const client = makeUserClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{
          max_session_seconds: 600,
          included_usage_seconds: 3600,
          model_usage_multipliers: { 'premium-model': 20_000 },
        }],
      },
      { used_seconds: 0, sessions_count: 0 },
    );
    const result = await checkUsageEntitlement(client as any, 'user-1', 'premium-model');
    expect(result.entitled).toBe(true);
    expect(result.modelMultiplierBps).toBe(20_000);
    expect(result.requiredSeconds).toBe(2);
  });

  it('denies entitlement for canceled subscription', async () => {
    const client = makeUserClient(
      {
        id: 'sub-1',
        status: 'canceled',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: null,
      },
      null,
    );
    const result = await checkUsageEntitlement(client as any, 'user-1');
    expect(result.entitled).toBe(false);
    expect(result.reason).toBe('No active cloud subscription');
  });
});

function makeAdminClient(subscription: any, usage: any, upsertFail = false) {
  let usedSeconds = usage?.used_seconds ?? 0;
  let sessionsCount = usage?.sessions_count ?? 0;
  return {
    from: vi.fn().mockImplementation((table: string) => {
      const chain: any = {
        maybeSingle: async () => ({ data: null, error: null }),
      };
      chain.select = () => chain;
      chain.eq = () => chain;

      if (table === 'subscriptions') {
        chain.in = () => chain;
        chain.maybeSingle = async () => ({ data: subscription, error: null });
      }
      if (table === 'subscription_usage') {
        chain.maybeSingle = async () => ({ data: { used_seconds: usedSeconds, sessions_count: sessionsCount }, error: null });
        chain.upsert = () => {
          if (upsertFail) {
            return {
              select: () => chain,
              maybeSingle: async () => ({ data: null, error: { code: '500', message: 'Upsert failed' } }),
            };
          }
          usedSeconds += 100;
          sessionsCount += 1;
          return {
            select: () => chain,
            maybeSingle: async () => ({ data: { id: 'su-1' }, error: null }),
          };
        };
        chain.single = async () => ({ data: { used_seconds: usedSeconds, sessions_count: sessionsCount }, error: null });
      }
      return chain;
    }),
    // Legacy database without migration 0021: exercise the fail-closed fallback.
    rpc: vi.fn().mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'function not found' } }),
  };
}

describe('recordCloudUsage', () => {
  it('records usage and returns updated balance', async () => {
    const admin = makeAdminClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{ included_usage_seconds: 3600, model_usage_multipliers: null }],
      },
      { used_seconds: 100, sessions_count: 0 },
    );
    const result = await recordCloudUsage(admin as any, {
      userId: 'user-1',
      subscriptionId: 'sub-1',
      sessionSeconds: 100,
      modelId: 'standard-model',
      service: 'cloud-inference',
    });
    expect(result.ok).toBe(true);
    expect(result.usedSeconds).toBeGreaterThan(100);
  });

  it('returns error when no active subscription', async () => {
    const admin = makeAdminClient(null, null);
    const result = await recordCloudUsage(admin as any, {
      userId: 'user-1',
      subscriptionId: 'sub-1',
      sessionSeconds: 100,
      service: 'cloud-inference',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('No active subscription for this user');
  });

  it('accumulates usage across consecutive recordings instead of overwriting', async () => {
    const admin = makeAdminClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{ max_session_seconds: 600, included_usage_seconds: 3600, model_usage_multipliers: null }],
      },
      { used_seconds: 0, sessions_count: 0 },
    );
    const input = {
      userId: 'user-1',
      subscriptionId: 'sub-1',
      sessionSeconds: 100,
      service: 'cloud-inference',
    };
    const first = await recordCloudUsage(admin as any, input);
    const second = await recordCloudUsage(admin as any, input);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.usedSeconds).toBe(200);
    expect(second.remainingSeconds).toBe(3400);
  });

  it('rejects a session longer than the plan max session duration', async () => {
    const admin = makeAdminClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{ max_session_seconds: 120, included_usage_seconds: 3600, model_usage_multipliers: null }],
      },
      { used_seconds: 0, sessions_count: 0 },
    );
    const result = await recordCloudUsage(admin as any, {
      userId: 'user-1',
      subscriptionId: 'sub-1',
      sessionSeconds: 300,
      service: 'cloud-inference',
    });
    expect(result).toMatchObject({ ok: false, error: 'SESSION_DURATION_EXCEEDS_PLAN_LIMIT' });
  });

  it('fails closed when the allowance would be exceeded', async () => {
    const admin = makeAdminClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{ max_session_seconds: 600, included_usage_seconds: 150, model_usage_multipliers: null }],
      },
      { used_seconds: 100, sessions_count: 1 },
    );
    const result = await recordCloudUsage(admin as any, {
      userId: 'user-1',
      subscriptionId: 'sub-1',
      sessionSeconds: 100,
      service: 'cloud-inference',
    });
    expect(result).toMatchObject({ ok: false, error: 'USAGE_ALLOWANCE_EXCEEDED' });
  });

  it('uses the server multiplier rather than a client-supplied one', async () => {
    const admin = makeAdminClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{ max_session_seconds: 600, included_usage_seconds: 3600, model_usage_multipliers: { premium: 20000 } }],
      },
      { used_seconds: 0, sessions_count: 0 },
    );
    const result = await recordCloudUsage(admin as any, {
      userId: 'user-1',
      subscriptionId: 'sub-1',
      sessionSeconds: 60,
      modelId: 'premium',
      modelMultiplierBps: 1,
      service: 'cloud-inference',
    });
    expect(result.ok).toBe(true);
    expect(result.usedSeconds).toBe(120);
  });
});

describe('getUsageState', () => {
  it('returns usage state for active subscription', async () => {
    const client = makeUserClient(
      {
        id: 'sub-1',
        status: 'active',
        current_period_start: new Date(Date.now() - 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
        plans: [{ included_usage_seconds: 3600, max_session_seconds: 600 }],
      },
      { used_seconds: 500, sessions_count: 3 },
    );
    const result = await getUsageState(client as any, 'user-1');
    expect(result).not.toBeNull();
    if (result) {
      expect(result.usedSeconds).toBe(500);
      expect(result.sessionsCount).toBe(3);
      expect(result.includedUsageSeconds).toBe(3600);
      expect(result.remainingSeconds).toBe(3100);
    }
  });

  it('returns null when no subscription', async () => {
    const client = makeUserClient(null, null);
    const result = await getUsageState(client as any, 'user-1');
    expect(result).toBeNull();
  });
});
