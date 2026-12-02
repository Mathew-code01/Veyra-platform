import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reconcileSubscriptions } from '../../src/modules/payments/payments.service.js';

const mocks = vi.hoisted(() => ({
  createPaymentProvider: vi.fn(() => {
    throw new Error('Payment provider is unavailable');
  }),
}));

// Reconciliation must not depend on a provider list API. If it ever tries to
// construct a provider, this mock makes the test fail loudly.
vi.mock('../../src/modules/payments/payment-provider.js', () => ({
  createPaymentProvider: mocks.createPaymentProvider,
}));

interface SubscriptionRow {
  id: string;
  user_id: string;
  provider_subscription_id: string | null;
  status: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  canceled_at: string | null;
}

function row(overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    id: 'sub-1',
    user_id: 'user-1',
    provider_subscription_id: 'prov-1',
    status: 'active',
    current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
    cancel_at_period_end: false,
    canceled_at: null,
    ...overrides,
  };
}

function createAdminClient(initialRows: SubscriptionRow[], queryError: { message: string } | null = null) {
  const state = initialRows.map((value) => ({ ...value }));
  const updates: Array<Record<string, unknown>> = [];
  const inserts: unknown[] = [];

  const from = vi.fn(() => {
    const select = vi.fn(() =>
      Promise.resolve({
        data: queryError ? null : state.map((value) => ({ ...value })),
        error: queryError,
      }),
    );

    const update = vi.fn((patch: Record<string, unknown>) => {
      const filters: Record<string, unknown> = {};
      const chain = {
        eq: vi.fn((column: string, value: unknown) => {
          filters[column] = value;
          return chain;
        }),
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
          const matched = state.filter((value) =>
            Object.entries(filters).every(([column, filterValue]) => (value as any)[column] === filterValue),
          );
          for (const value of matched) Object.assign(value, patch);
          updates.push({ ...filters, patch });
          return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
        },
      };
      return chain;
    });

    const insert = vi.fn((payload: unknown) => {
      inserts.push(payload);
      return Promise.resolve({ error: null });
    });

    return { select, update, insert };
  });

  return { adminClient: { from } as any, state, updates, inserts, from };
}

describe('reconcileSubscriptions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is idempotent: a second pass makes no changes', async () => {
    const { adminClient, state, updates, inserts } = createAdminClient([
      row({ id: 'valid', status: 'active' }),
      row({ id: 'expired', current_period_end: new Date(Date.now() - 60_000).toISOString() }),
    ]);

    const first = await reconcileSubscriptions(adminClient);
    expect(first.reconciled).toBe(2);
    expect(first.expired).toBe(1);
    expect(first.subscriptions.find((s) => s.id === 'expired')?.status).toBe('canceled');
    expect(updates).toHaveLength(1);

    const second = await reconcileSubscriptions(adminClient);
    expect(second.expired).toBe(0);
    expect(updates).toHaveLength(1);
    expect(state.find((s) => s.id === 'valid')?.status).toBe('active');
    expect(inserts).toHaveLength(0);
  });

  it('cancels expired paid subscriptions without granting access from unverified data', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const { adminClient, state } = createAdminClient([
      row({ id: 'a', status: 'active', current_period_end: past }),
      row({ id: 'b', status: 'trialing', current_period_end: past }),
      row({ id: 'c', status: 'past_due', current_period_end: past }),
      row({ id: 'd', status: 'canceled', current_period_end: past }),
      row({ id: 'e', status: 'active', current_period_end: 'not-a-date' }),
      row({ id: 'f', status: 'active', current_period_end: null }),
    ]);

    const result = await reconcileSubscriptions(adminClient);
    expect(result.expired).toBe(3);
    for (const id of ['a', 'b', 'c']) {
      const subscription = state.find((s) => s.id === id)!;
      expect(subscription.status).toBe('canceled');
      expect(subscription.cancel_at_period_end).toBe(true);
      expect(subscription.canceled_at).toBeTruthy();
    }
    expect(state.find((s) => s.id === 'd')?.status).toBe('canceled');
    expect(state.find((s) => s.id === 'e')?.status).toBe('active');
    expect(state.find((s) => s.id === 'f')?.status).toBe('active');
    expect(result.subscriptions.every((s) => s.status !== 'active' || s.id === 'e' || s.id === 'f')).toBe(true);
  });

  it('never applies a cross-user update', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const { adminClient, updates } = createAdminClient([
      row({ id: 'sub-1', user_id: 'user-1', current_period_end: past }),
      row({ id: 'sub-2', user_id: 'user-2', current_period_end: past }),
      row({ id: 'sub-3', user_id: 'user-3' }),
    ]);

    await reconcileSubscriptions(adminClient);

    expect(updates).toHaveLength(2);
    for (const update of updates) {
      expect(update).toMatchObject({ id: expect.any(String), user_id: expect.any(String), status: 'active' });
      expect(update.id).toBe(update.user_id === 'user-1' ? 'sub-1' : 'sub-2');
    }
    expect(updates.some((update) => update.id === 'sub-3')).toBe(false);
  });

  it('does not contact the payment provider when provider setup fails', async () => {
    const { adminClient } = createAdminClient([
      row({ current_period_end: new Date(Date.now() - 60_000).toISOString() }),
    ]);

    const result = await reconcileSubscriptions(adminClient);
    expect(result.expired).toBe(1);
    expect(mocks.createPaymentProvider).not.toHaveBeenCalled();
  });

  it('records an audit event only when an authenticated actor is supplied', async () => {
    const { adminClient, inserts } = createAdminClient([
      row({ current_period_end: new Date(Date.now() - 60_000).toISOString() }),
    ]);

    await reconcileSubscriptions(adminClient);
    expect(inserts).toHaveLength(0);

    await reconcileSubscriptions(adminClient, 'admin-user-1');
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      admin_user_id: 'admin-user-1',
      action: 'subscription_reconciliation',
      metadata: { expired: 0, reconciled: 1 },
    });
  });

  it('propagates database query failures', async () => {
    const { adminClient } = createAdminClient([], { message: 'database unavailable' });

    await expect(reconcileSubscriptions(adminClient)).rejects.toThrow('database unavailable');
    expect(mocks.createPaymentProvider).not.toHaveBeenCalled();
  });
});
