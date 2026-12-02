import { describe, it, expect, vi } from 'vitest';
import {
  fetchVerifiedRate,
  fetchVerifiedRates,
  VERIFIED_RATE_SOURCE,
} from '../../src/modules/pricing/verified-exchange-rate.service.js';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const UPDATED = Math.floor(NOW / 1000) - 3600;

function response(payload: unknown, ok = true): Response {
  return {
    ok,
    json: async () => payload,
  } as Response;
}

function validPayload(base = 'USD') {
  return {
    result: 'success',
    provider: 'https://www.exchangerate-api.com',
    base_code: base,
    time_last_update_unix: UPDATED,
    rates: { USD: 1, NGN: 1400.5, ZAR: 17.4, GHS: 11.9, KES: 130.2 },
  };
}

describe('verified exchange rates', () => {
  it('returns a validated rate with its provider timestamp', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(validPayload()));
    const rate = await fetchVerifiedRate('USD', 'ZAR', fetchImpl as unknown as typeof fetch, NOW);
    expect(rate).toMatchObject({
      baseCurrency: 'USD',
      targetCurrency: 'ZAR',
      rate: 17.4,
      source: VERIFIED_RATE_SOURCE,
      rateTimestamp: new Date(UPDATED * 1000).toISOString(),
    });
  });

  it('rejects failures, wrong base, missing/invalid rates and future timestamps', async () => {
    await expect(fetchVerifiedRate('USD', 'ZAR', vi.fn().mockResolvedValue(response(validPayload(), false)) as unknown as typeof fetch, NOW)).resolves.toBeNull();
    await expect(fetchVerifiedRate('USD', 'ZAR', vi.fn().mockResolvedValue(response({ ...validPayload(), result: 'error' })) as unknown as typeof fetch, NOW)).resolves.toBeNull();
    await expect(fetchVerifiedRate('USD', 'ZAR', vi.fn().mockResolvedValue(response({ ...validPayload(), base_code: 'EUR' })) as unknown as typeof fetch, NOW)).resolves.toBeNull();
    await expect(fetchVerifiedRate('USD', 'ZAR', vi.fn().mockResolvedValue(response({ ...validPayload(), rates: { USD: 1 } })) as unknown as typeof fetch, NOW)).resolves.toBeNull();
    await expect(fetchVerifiedRate('USD', 'ZAR', vi.fn().mockResolvedValue(response({ ...validPayload(), rates: { USD: 1, ZAR: 0 } })) as unknown as typeof fetch, NOW)).resolves.toBeNull();
    await expect(fetchVerifiedRate('USD', 'ZAR', vi.fn().mockResolvedValue(response({ ...validPayload(), time_last_update_unix: Math.floor(NOW / 1000) + 5000 })) as unknown as typeof fetch, NOW)).resolves.toBeNull();
  });

  it('never returns a hardcoded fallback when the provider is unavailable', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'));
    await expect(fetchVerifiedRate('USD', 'NGN', fetchImpl as unknown as typeof fetch, NOW)).resolves.toBeNull();
  });

  it('validates the full rate table for the /latest view', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(validPayload()));
    const result = await fetchVerifiedRates('USD', fetchImpl as unknown as typeof fetch, NOW);
    expect(result?.source).toBe(VERIFIED_RATE_SOURCE);
    expect(result?.rates.NGN).toBe(1400.5);
    expect(result?.rateTimestamp).toBe(new Date(UPDATED * 1000).toISOString());
  });

  it('treats same-currency pairs as identity (no provider call)', async () => {
    const fetchImpl = vi.fn();
    await expect(fetchVerifiedRate('USD', 'USD', fetchImpl as unknown as typeof fetch, NOW)).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
