import { describe, it, expect, vi } from 'vitest';
import {
  getCreditCatalogue,
  quoteCreditPurchaseFromDb,
  isMissingPricingSchema,
} from '../../src/modules/pricing/credit-pricing.service.js';

function chain(result: unknown, table = 'other') {
  const c: any = {
    select: () => c,
    eq: () => c,
    order: () => c,
    limit: () => c,
    maybeSingle: async () => table === 'credit_price_books' && (result as any)?.__throw
      ? { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.credit_price_books' in the schema cache" } }
      : { data: result, error: null },
    then: (resolve: (v: unknown) => unknown) => resolve({ data: result, error: null }),
  };
  return c;
}

function adminWith(books: unknown) {
  return {
    from: vi.fn((table: string) => chain(table === 'credit_price_books' ? books : [], table)),
  };
}

describe('credit pricing failure handling', () => {
  it('classifies missing-schema errors', () => {
    expect(isMissingPricingSchema({ code: 'PGRST205' })).toBe(true);
    expect(isMissingPricingSchema({ code: '42P01' })).toBe(true);
    expect(isMissingPricingSchema({ message: 'relation does not exist' })).toBe(true);
    expect(isMissingPricingSchema({ code: '500', message: 'boom' })).toBe(false);
  });

  it('returns a controlled empty catalogue when the price-book table is missing', async () => {
    const admin = adminWith({ __throw: true });
    const result = await getCreditCatalogue(admin as any, 'NG', 'NGN');
    expect(result).toMatchObject({
      available: false,
      checkoutAvailable: false,
      priceBook: null,
      reason: 'NO_ACTIVE_CREDIT_PRICE_BOOK',
    });
  });

  it('returns an invalid-configuration reason instead of throwing when tiers are missing', async () => {
    const book = {
      id: 'book-1', region: 'NG', currency: 'NGN', version: 1,
      base_unit_price_cents: 100, min_quantity: 1, max_quantity: 10, quantity_step: 1,
    };
    const admin = adminWith(book);
    const result = await getCreditCatalogue(admin as any, 'NG', 'NGN');
    expect(result.available).toBe(false);
    expect(result.reason).toContain('INVALID_CREDIT_PRICE_BOOK');
  });

  it('fails closed for quotes when the price-book table is missing', async () => {
    const admin = adminWith({ __throw: true });
    const result = await quoteCreditPurchaseFromDb(admin as any, 'NG', 'NGN', 3);
    expect(result).toMatchObject({ ok: false, code: 'CREDIT_CATALOGUE_UNAVAILABLE' });
  });

  it('still propagates unexpected database errors', async () => {
    const failingChain: any = {
      select: () => failingChain,
      eq: () => failingChain,
      order: () => failingChain,
      limit: () => failingChain,
      maybeSingle: async () => { throw new Error('connection lost'); },
    };
    const admin = { from: vi.fn(() => failingChain) };
    await expect(getCreditCatalogue(admin as any, 'NG', 'NGN')).rejects.toThrow('connection lost');
  });
});
