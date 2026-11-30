import { describe, it, expect } from 'vitest';
import {
  annualDiscountBps,
  presentPlan,
  quoteCreditPurchase,
  unitPriceForQuantity,
  validateCreditPriceBook,
  validateSubscriptionOfferSet,
  type CreditPriceBookConfig,
} from '../../src/modules/pricing/pricing-catalogue.js';

const USD = 'USD';

function offer(interval: 'weekly' | 'monthly' | 'yearly', amountCents: number) {
  return { interval, amountCents, currency: USD, isActive: true };
}

describe('subscription offer validation', () => {
  it('accepts weekly > monthly / 4 and annual < monthly x 12', () => {
    const result = validateSubscriptionOfferSet([
      offer('weekly', 1_500),
      offer('monthly', 5_000),
      offer('yearly', 50_000),
    ]);
    expect(result.ok).toBe(true);
  });

  it('rejects four weekly payments that are not more expensive than one month', () => {
    const result = validateSubscriptionOfferSet([offer('weekly', 1_250), offer('monthly', 5_000)]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_WEEKLY_RELATIONSHIP');
  });

  it('rejects an annual price that is not cheaper than twelve monthly payments', () => {
    const result = validateSubscriptionOfferSet([offer('monthly', 5_000), offer('yearly', 60_000)]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_ANNUAL_RELATIONSHIP');
  });

  it('rejects duplicate intervals for one currency', () => {
    const result = validateSubscriptionOfferSet([offer('monthly', 5_000), offer('monthly', 6_000)]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('DUPLICATE_INTERVAL');
  });

  it('presents an annual discount derived from twelve monthly invoices', () => {
    expect(annualDiscountBps(5_000, 50_000)).toBe(1_667);
    const plan = presentPlan(
      {
        id: 'plan-1',
        name: 'Studio',
        prices: [offer('monthly', 5_000), offer('yearly', 50_000)],
      },
      USD,
    );
    const yearly = plan.offers.find((candidate) => candidate.interval === 'yearly');
    expect(yearly?.discountCents).toBe(10_000);
    expect(yearly?.equivalentMonthlyCents).toBe(4_167);
  });
});

const baseBook: CreditPriceBookConfig = {
  id: 'book-1',
  currency: USD,
  region: 'NG',
  version: 3,
  baseUnitPriceCents: 10,
  minQuantity: 100,
  maxQuantity: 10_000,
  quantityStep: 100,
  tiers: [
    { minQuantity: 100, maxQuantity: 999, unitDiscountBps: 0 },
    { minQuantity: 1_000, maxQuantity: 4_999, unitDiscountBps: 1_000 },
    { minQuantity: 5_000, maxQuantity: null, unitDiscountBps: 2_000 },
  ],
  presets: [
    { quantity: 500, label: 'Starter' },
    { quantity: 2_000, label: 'Studio', isFeatured: true },
  ],
};

describe('credit price book', () => {
  it('validates a gapless, monotonically cheaper tier ladder', () => {
    expect(validateCreditPriceBook(baseBook)).toEqual({ ok: true });
  });

  it('rejects a tier ladder that does not start at the book minimum', () => {
    const invalid = { ...baseBook, tiers: [{ minQuantity: 200, maxQuantity: null, unitDiscountBps: 0 }] };
    expect(validateCreditPriceBook(invalid).ok).toBe(false);
  });

  it('rejects tiers whose unit price does not fall strictly', () => {
    const invalid = {
      ...baseBook,
      tiers: [
        { minQuantity: 100, maxQuantity: 999, unitDiscountBps: 1_000 },
        { minQuantity: 1_000, maxQuantity: null, unitDiscountBps: 1_000 },
      ],
    };
    expect(validateCreditPriceBook(invalid).ok).toBe(false);
  });

  it('selects the tier that contains the quantity', () => {
    const tier = unitPriceForQuantity(baseBook, 2_000);
    expect(tier.discountBps).toBe(1_000);
    expect(tier.unitPriceCents).toBe(9);
  });

  it('rounds the unit price up so rounding never undercharges', () => {
    const book = { ...baseBook, baseUnitPriceCents: 101, tiers: [{ minQuantity: 100, maxQuantity: null, unitDiscountBps: 333 }] };
    const quote = quoteCreditPurchase(book, 100);
    // 101 * 0.9667 = 97.6367 -> ceil = 98
    expect(quote.unitPriceCents).toBe(98);
    expect(quote.totalCents).toBe(9_800);
  });

  it('computes savings against the base unit price', () => {
    const quote = quoteCreditPurchase(baseBook, 2_000);
    expect(quote.unitPriceCents).toBe(9);
    expect(quote.totalCents).toBe(18_000);
    expect(quote.savingsCents).toBe(2_000);
  });

  it('rejects quantities outside the book bounds or off the step', () => {
    expect(() => quoteCreditPurchase(baseBook, 50)).toThrow();
    expect(() => quoteCreditPurchase(baseBook, 10_100)).toThrow();
    expect(() => quoteCreditPurchase(baseBook, 150)).toThrow();
  });
});
