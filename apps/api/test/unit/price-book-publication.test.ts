import { describe, it, expect, vi } from 'vitest';
import { previewPriceBook, publishPriceBook } from '../../src/modules/admin/price-book.service.js';

function chain(result: unknown) {
  const c: any = {
    select: () => c,
    eq: () => c,
    order: () => c,
    limit: () => c,
    gt: () => c,
    update: () => c,
    insert: () => c,
    single: async () => ({ data: result, error: null }),
    maybeSingle: async () => ({ data: result, error: null }),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: result, error: null }),
  };
  return c;
}

function mockAdmin(book: unknown, tiers: unknown[], presets: unknown[]) {
  return {
    from: vi.fn((table: string) => {
      if (table === 'credit_price_books') return chain(book);
      if (table === 'credit_price_tiers') return chain(tiers);
      if (table === 'credit_package_presets') return chain(presets);
      if (table === 'plans') return chain([]);
      if (table === 'plan_prices') return chain([]);
      return chain(null);
    }),
  };
}

describe('price book publication controls', () => {
  const book = {
    id: 'book-1', region: 'ZA', currency: 'ZAR', version: 1,
    base_unit_price_cents: 100, min_quantity: 1, max_quantity: 10,
    quantity_step: 1, is_active: false, effective_at: null, expires_at: null,
  };

  it('refuses to publish a book with no tiers', async () => {
    const admin = mockAdmin(book, [], []);
    await expect(publishPriceBook(admin as any, 'admin-1', 'book-1'))
      .rejects.toThrow('At least one credit tier is required');
  });

  it('returns an invalid preview instead of a customer view for a malformed draft', async () => {
    const admin = mockAdmin(book, [], []);
    const result = await previewPriceBook(admin as any, 'book-1', 'ZA', 'ZAR');
    expect(result).toMatchObject({
      isPreview: true,
      valid: false,
      priceBook: null,
      reason: 'At least one credit tier is required',
    });
  });

  it('previews a valid draft without activating it', async () => {
    const tiers = [{ min_quantity: 1, max_quantity: null, unit_discount_bps: 0, label: null }];
    const presets = [{ quantity: 1, label: null, is_featured: true, sort_order: 0 }];
    const admin = mockAdmin(book, tiers, presets);
    const result = await previewPriceBook(admin as any, 'book-1', 'ZA', 'ZAR');
    expect(result.valid).toBe(true);
    expect(result.isPreview).toBe(true);
    expect(result.isActiveBook).toBe(false);
    expect(result.priceBook?.presets[0]).toMatchObject({ quantity: 1, totalCents: 100 });
  });
});
