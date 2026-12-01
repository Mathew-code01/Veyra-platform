import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  fetchAndStoreExchangeRates,
  getExchangeRateWithFallback,
} from '../../src/modules/pricing/exchange-rate-fetch.service.js';

/**
 * Mock Supabase admin client for exchange rate tests.
 */
function mockAdminClient(overrides: {
  storeShouldFail?: boolean;
  storedRate?: { rate: number; source: string; fetchedAt: string; expiresAt: string } | null;
}) {
  const { storeShouldFail = false, storedRate = null } = overrides;

  return {
    from: vi.fn().mockImplementation((table: string) => {
      const chain: Record<string, any> = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        gt: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockImplementation(() => {
          if (table === 'exchange_rate_history') {
            return Promise.resolve({ data: storedRate, error: null });
          }
          return Promise.resolve({ data: null, error: { code: 'PGRST116' } });
        }),
        upsert: vi.fn().mockImplementation(() => {
          if (storeShouldFail) {
            return {
              select: vi.fn().mockReturnThis(),
              single: vi.fn().mockResolvedValue({
                data: null,
                error: { code: '500', message: 'Store failed' },
              }),
            };
          }
          return {
            select: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({
              data: {
                id: 'erh-1',
                base_currency: 'USD',
                target_currency: 'NGN',
                rate: 1500,
                source: 'frankfurter',
                fetched_at: new Date().toISOString(),
                expires_at: new Date(Date.now() + 86_400_000).toISOString(),
              },
              error: null,
            }),
          };
        }),
      };
      return chain;
    }),
  };
}

describe('fetchAndStoreExchangeRates', () => {
  it('handles fetch failures gracefully when store fails', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    fetchMock.mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({
        rates: { NGN: 1500, ZAR: 18.5 },
        date: '2026-11-30',
      }),
    });

    const admin = mockAdminClient({ storeShouldFail: true });
    const result = await fetchAndStoreExchangeRates(admin as any, null, { ttlHours: 24 });

    // When store fails, all fetches should fail
    expect(result.failed.length).toBeGreaterThan(0);

    vi.unstubAllGlobals();
  });

});

describe('getExchangeRateWithFallback', () => {
  it('returns stored non-expired rate', async () => {
    const storedRate = {
      rate: 1500,
      source: 'frankfurter',
      fetchedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const admin = mockAdminClient({ storedRate });
    const result = await getExchangeRateWithFallback(admin as any, 'USD', 'NGN', {
      allowLiveFetch: false,
    });
    expect(result).not.toBeNull();
    if (result) {
      expect(result.rate).toBe(1500);
      expect(result.source).toBe('frankfurter');
    }
  });

  it('returns null when no rate available and live fetch disabled', async () => {
    const admin = mockAdminClient({ storedRate: null });
    const result = await getExchangeRateWithFallback(admin as any, 'USD', 'NGN', {
      allowLiveFetch: false,
    });
    expect(result).toBeNull();
  });

  it('returns expired stored rate as fallback', async () => {
    const storedRate = {
      rate: 1500,
      source: 'frankfurter',
      fetchedAt: new Date(Date.now() - 172_800_000).toISOString(), // 2 days ago
      expiresAt: new Date(Date.now() - 86_400_000).toISOString(), // expired 1 day ago
    };
    const admin = mockAdminClient({ storedRate });
    const result = await getExchangeRateWithFallback(admin as any, 'USD', 'NGN', {
      allowLiveFetch: false,
    });
    expect(result).not.toBeNull();
    if (result) {
      expect(result.rate).toBe(1500);
    }
  });
});
