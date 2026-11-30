/**
 * Authoritative pricing catalogue maths.
 *
 * This module is deliberately pure: it takes configured data from the
 * database, validates the commercial relationships and produces the public
 * catalogue and credit quotes. No price is ever accepted from a client and no
 * floating point value is used for money.
 *
 * All money is expressed in integer minor units (kobo/cents/pesewas). A
 * currency exponent of 2 is assumed for the Paystack settlement currencies
 * currently supported by the Platform, but every helper still receives the
 * exponent explicitly so this can be extended without rewriting callers.
 */

export const BILLING_INTERVALS = ['weekly', 'monthly', 'yearly'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export type Money = {
  currency: string;
  amountCents: number;
};

export type RawPrice = {
  interval: BillingInterval;
  amountCents: number;
  currency: string;
  providerPriceId?: string | null;
  isActive?: boolean;
};

export type RawPlan = {
  id: string;
  name: string;
  description?: string | null;
  family?: string | null;
  isFeatured?: boolean;
  prices: RawPrice[];
};

export type PricingErrorCode =
  | 'INVALID_CURRENCY'
  | 'INVALID_AMOUNT'
  | 'INVALID_WEEKLY_RELATIONSHIP'
  | 'INVALID_ANNUAL_RELATIONSHIP'
  | 'DUPLICATE_INTERVAL'
  | 'INVALID_CREDIT_QUANTITY'
  | 'INVALID_CREDIT_BASE_PRICE'
  | 'INVALID_CREDIT_TIER'
  | 'NON_MONOTONIC_CREDIT_TIERS'
  | 'UNSUPPORTED_CREDIT_QUANTITY';

export class PricingConfigurationError extends Error {
  readonly code: PricingErrorCode;

  constructor(code: PricingErrorCode, message: string) {
    super(message);
    this.name = 'PricingConfigurationError';
    this.code = code;
  }
}

export type OfferPresentation = {
  interval: BillingInterval;
  currency: string;
  amountCents: number;
  /** Only meaningful for annual offers; derived from 12 x monthly. */
  equivalentMonthlyCents: number | null;
  /** Only meaningful for weekly offers; derived from monthly / 4. */
  equivalentWeeklyCents: number | null;
  /** Discount against the comparable monthly rate, in basis points. */
  discountBps: number;
  discountCents: number;
  isAvailable: boolean;
  providerPriceId: string | null;
};

export type PlanPresentation = {
  planId: string;
  name: string;
  description?: string;
  family: string;
  isFeatured: boolean;
  currency: string;
  offers: OfferPresentation[];
};

export type PublicCatalogue = {
  currency: string;
  region: string;
  priceVersion: string;
  retrievedAt: string;
  plans: PlanPresentation[];
};

function assertCurrency(currency: string): void {
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new PricingConfigurationError('INVALID_CURRENCY', `Unsupported currency: ${currency}`);
  }
}

function assertPositiveAmount(amountCents: number, label: string): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new PricingConfigurationError('INVALID_AMOUNT', `${label} must be a positive integer in minor units`);
  }
}

/**
 * Annual discount against paying twelve monthly invoices.
 * Returns basis points (0..10000) using integer arithmetic.
 */
export function annualDiscountBps(monthlyCents: number, annualCents: number): number {
  assertPositiveAmount(monthlyCents, 'Monthly price');
  assertPositiveAmount(annualCents, 'Annual price');
  const yearlyEquivalent = monthlyCents * 12;
  return Math.round(((yearlyEquivalent - annualCents) * 10_000) / yearlyEquivalent);
}

export function annualDiscountCents(monthlyCents: number, annualCents: number): number {
  return monthlyCents * 12 - annualCents;
}

/**
 * Validate the server-authoritative subscription relationships:
 *   - 4 x weekly must cost more than 1 x monthly.
 *   - 12 x monthly must cost more than 1 x yearly.
 *
 * The rules are only enforced when both sides of a comparison are configured.
 * A catalogue with a single interval is valid; the relationship simply cannot
 * be inferred.
 */
export function validateSubscriptionOfferSet(
  prices: RawPrice[],
  options: { currency?: string } = {},
): { ok: true } | { ok: false; code: PricingErrorCode; message: string } {
  const seen = new Set<BillingInterval>();
  const byInterval = new Map<BillingInterval, number>();

  for (const price of prices) {
    if (!price.isActive) continue;
    const currency = options.currency ?? price.currency;
    assertCurrency(currency);
    if (price.currency !== currency) {
      return {
        ok: false,
        code: 'INVALID_CURRENCY',
        message: `Offer currency ${price.currency} does not match catalogue currency ${currency}`,
      };
    }
    if (!Number.isSafeInteger(price.amountCents) || price.amountCents <= 0) {
      return { ok: false, code: 'INVALID_AMOUNT', message: `${price.interval} price must be a positive integer` };
    }
    if (seen.has(price.interval)) {
      return {
        ok: false,
        code: 'DUPLICATE_INTERVAL',
        message: `Duplicate ${price.interval} price for one plan and currency`,
      };
    }
    seen.add(price.interval);
    byInterval.set(price.interval, price.amountCents);
  }

  const weekly = byInterval.get('weekly');
  const monthly = byInterval.get('monthly');
  const yearly = byInterval.get('yearly');

  if (weekly !== undefined && monthly !== undefined && weekly * 4 <= monthly) {
    return {
      ok: false,
      code: 'INVALID_WEEKLY_RELATIONSHIP',
      message: 'Four weekly payments must cost more than one monthly payment',
    };
  }

  if (monthly !== undefined && yearly !== undefined && monthly * 12 <= yearly) {
    return {
      ok: false,
      code: 'INVALID_ANNUAL_RELATIONSHIP',
      message: 'Twelve monthly payments must cost more than one annual payment',
    };
  }

  return { ok: true };
}

/**
 * Present one plan's configured offers for a public pricing response.
 * Throws PricingConfigurationError when configured values violate the
 * commercial rules so an invalid catalogue is never shown as purchasable.
 */
export function presentPlan(plan: RawPlan, currency: string): PlanPresentation {
  assertCurrency(currency);
  const active = plan.prices.filter((price) => price.isActive !== false && price.currency === currency);
  const validation = validateSubscriptionOfferSet(active, { currency });
  if (!validation.ok) {
    throw new PricingConfigurationError(validation.code, validation.message);
  }

  const monthly = active.find((price) => price.interval === 'monthly')?.amountCents;
  const annual = active.find((price) => price.interval === 'yearly')?.amountCents;
  const weekly = active.find((price) => price.interval === 'weekly')?.amountCents;

  const offers: OfferPresentation[] = active
    .slice()
    .sort((a, b) => BILLING_INTERVALS.indexOf(a.interval) - BILLING_INTERVALS.indexOf(b.interval))
    .map((price) => {
      let discountBps = 0;
      let discountCents = 0;
      let equivalentMonthlyCents: number | null = null;
      let equivalentWeeklyCents: number | null = null;

      if (price.interval === 'yearly' && monthly !== undefined) {
        discountBps = annualDiscountBps(monthly, price.amountCents);
        discountCents = annualDiscountCents(monthly, price.amountCents);
        equivalentMonthlyCents = Math.round(price.amountCents / 12);
      } else if (price.interval === 'weekly' && monthly !== undefined) {
        equivalentMonthlyCents = Math.round(price.amountCents * 4);
      } else if (price.interval === 'monthly' && weekly !== undefined) {
        equivalentWeeklyCents = Math.round(price.amountCents / 4);
      }

      return {
        interval: price.interval,
        currency: price.currency,
        amountCents: price.amountCents,
        equivalentMonthlyCents,
        equivalentWeeklyCents,
        discountBps,
        discountCents,
        isAvailable: price.amountCents > 0,
        providerPriceId: price.providerPriceId ?? null,
      };
    });

  // Keep the annual calculation honest even when the interval ordering above
  // changes. A yearly offer must always be cheaper than 12 monthly invoices.
  if (annual !== undefined && monthly !== undefined && annual >= monthly * 12) {
    throw new PricingConfigurationError(
      'INVALID_ANNUAL_RELATIONSHIP',
      'Annual price must be lower than twelve monthly payments',
    );
  }

  return {
    planId: plan.id,
    name: plan.name,
    description: plan.description ?? undefined,
    family: plan.family ?? 'cloud',
    isFeatured: plan.isFeatured === true,
    currency,
    offers,
  };
}

/* ------------------------------------------------------------------------- */
/* Credit pricing                                                             */
/* ------------------------------------------------------------------------- */

export type CreditTierConfig = {
  minQuantity: number;
  maxQuantity: number | null;
  /** Discount against the book's base unit price, 0..9999 basis points. */
  unitDiscountBps: number;
  label?: string;
};

export type CreditPresetConfig = {
  quantity: number;
  label?: string;
  isFeatured?: boolean;
  sortOrder?: number;
};

export type CreditPriceBookConfig = {
  id: string;
  currency: string;
  region: string;
  version: number;
  baseUnitPriceCents: number;
  minQuantity: number;
  maxQuantity: number;
  quantityStep: number;
  tiers: CreditTierConfig[];
  presets: CreditPresetConfig[];
};

export type CreditQuote = {
  priceBookId: string;
  pricingVersion: number;
  currency: string;
  region: string;
  quantity: number;
  baseUnitPriceCents: number;
  unitPriceCents: number;
  totalCents: number;
  savingsCents: number;
  discountBps: number;
  tier: { minQuantity: number; maxQuantity: number | null; label?: string };
};

export type CreditTierPresentation = {
  minQuantity: number;
  maxQuantity: number | null;
  unitPriceCents: number;
  discountBps: number;
  label?: string;
};

export type CreditCataloguePresentation = {
  priceBookId: string;
  version: number;
  currency: string;
  region: string;
  baseUnitPriceCents: number;
  minQuantity: number;
  maxQuantity: number;
  quantityStep: number;
  tiers: CreditTierPresentation[];
  presets: Array<{
    quantity: number;
    label?: string;
    isFeatured: boolean;
    totalCents: number;
    unitPriceCents: number;
    discountBps: number;
    savingsCents: number;
  }>;
};

function isValidQuantity(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

/**
 * Unit price for a quantity, rounded up to the next minor unit so rounding can
 * never undercharge. The tier is selected by the tier whose min/max range
 * contains the requested quantity.
 */
export function unitPriceForQuantity(
  book: Pick<CreditPriceBookConfig, 'baseUnitPriceCents' | 'tiers'>,
  quantity: number,
): { unitPriceCents: number; discountBps: number; tier: CreditTierConfig } {
  if (!isValidQuantity(quantity)) {
    throw new PricingConfigurationError('INVALID_CREDIT_QUANTITY', 'Credit quantity must be a positive integer');
  }
  const tier = book.tiers
    .slice()
    .sort((a, b) => a.minQuantity - b.minQuantity)
    .find(
      (candidate) =>
        quantity >= candidate.minQuantity &&
        (candidate.maxQuantity === null || quantity <= candidate.maxQuantity),
    );

  if (!tier) {
    throw new PricingConfigurationError(
      'UNSUPPORTED_CREDIT_QUANTITY',
      `No credit tier is configured for quantity ${quantity}`,
    );
  }

  if (!Number.isSafeInteger(book.baseUnitPriceCents) || book.baseUnitPriceCents <= 0) {
    throw new PricingConfigurationError('INVALID_CREDIT_BASE_PRICE', 'Base credit unit price must be positive');
  }
  if (!Number.isInteger(tier.unitDiscountBps) || tier.unitDiscountBps < 0 || tier.unitDiscountBps >= 10_000) {
    throw new PricingConfigurationError('INVALID_CREDIT_TIER', 'Credit tier discount must be between 0 and 9999 bps');
  }

  const numerator = book.baseUnitPriceCents * (10_000 - tier.unitDiscountBps);
  const unitPriceCents = Math.ceil(numerator / 10_000);
  return { unitPriceCents, discountBps: tier.unitDiscountBps, tier };
}

export function quoteCreditPurchase(book: CreditPriceBookConfig, quantity: number): CreditQuote {
  assertCurrency(book.currency);
  if (!isValidQuantity(quantity)) {
    throw new PricingConfigurationError('INVALID_CREDIT_QUANTITY', 'Credit quantity must be a positive integer');
  }
  if (
    quantity < book.minQuantity ||
    quantity > book.maxQuantity ||
    (book.quantityStep > 1 && (quantity - book.minQuantity) % book.quantityStep !== 0)
  ) {
    throw new PricingConfigurationError(
      'INVALID_CREDIT_QUANTITY',
      `Choose a credit quantity between ${book.minQuantity} and ${book.maxQuantity} in steps of ${book.quantityStep}`,
    );
  }

  const { unitPriceCents, discountBps, tier } = unitPriceForQuantity(book, quantity);
  const totalCents = unitPriceCents * quantity;
  const baseTotalCents = book.baseUnitPriceCents * quantity;

  return {
    priceBookId: book.id,
    pricingVersion: book.version,
    currency: book.currency,
    region: book.region,
    quantity,
    baseUnitPriceCents: book.baseUnitPriceCents,
    unitPriceCents,
    totalCents,
    savingsCents: baseTotalCents - totalCents,
    discountBps,
    tier: {
      minQuantity: tier.minQuantity,
      maxQuantity: tier.maxQuantity,
      label: tier.label,
    },
  };
}

/**
 * Validate a complete credit price book. Throws when tiers overlap, leave
 * gaps, carry invalid values, or fail to deliver progressively better unit
 * pricing at each tier threshold.
 */
export function validateCreditPriceBook(book: CreditPriceBookConfig): { ok: true } | { ok: false; message: string } {
  try {
    assertCurrency(book.currency);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Invalid currency' };
  }
  if (!Number.isSafeInteger(book.baseUnitPriceCents) || book.baseUnitPriceCents <= 0) {
    return { ok: false, message: 'Base credit unit price must be positive' };
  }
  if (!isValidQuantity(book.minQuantity) || !isValidQuantity(book.maxQuantity) || book.maxQuantity < book.minQuantity) {
    return { ok: false, message: 'Credit quantity bounds are invalid' };
  }
  if (!isValidQuantity(book.quantityStep)) {
    return { ok: false, message: 'Credit quantity step is invalid' };
  }
  if (!Array.isArray(book.tiers) || book.tiers.length === 0) {
    return { ok: false, message: 'At least one credit tier is required' };
  }

  const tiers = book.tiers.slice().sort((a, b) => a.minQuantity - b.minQuantity);
  let expectedMin = book.minQuantity;
  let previousUnitPrice: number | null = null;

  for (const tier of tiers) {
    if (!isValidQuantity(tier.minQuantity) || tier.minQuantity !== expectedMin) {
      return { ok: false, message: 'Credit tiers must start at the book minimum and leave no gaps' };
    }
    if (tier.maxQuantity !== null && (!isValidQuantity(tier.maxQuantity) || tier.maxQuantity < tier.minQuantity)) {
      return { ok: false, message: 'Credit tier range is invalid' };
    }
    if (tier.maxQuantity !== null && tier.maxQuantity > book.maxQuantity) {
      return { ok: false, message: 'Credit tier exceeds the book maximum quantity' };
    }
    if (!Number.isInteger(tier.unitDiscountBps) || tier.unitDiscountBps < 0 || tier.unitDiscountBps >= 10_000) {
      return { ok: false, message: 'Credit tier discount is invalid' };
    }

    const unitPrice = Math.ceil((book.baseUnitPriceCents * (10_000 - tier.unitDiscountBps)) / 10_000);
    if (previousUnitPrice !== null && unitPrice >= previousUnitPrice) {
      return {
        ok: false,
        message: 'Each larger credit tier must have a strictly lower effective unit price',
      };
    }
    previousUnitPrice = unitPrice;

    if (tier.maxQuantity === null) {
      expectedMin = book.maxQuantity + 1;
    } else {
      expectedMin = tier.maxQuantity + 1;
    }
  }

  const last = tiers[tiers.length - 1];
  if (last.maxQuantity !== null && last.maxQuantity < book.maxQuantity) {
    return { ok: false, message: 'Credit tiers do not cover the full quantity range' };
  }

  for (const preset of book.presets) {
    if (!isValidQuantity(preset.quantity) || preset.quantity < book.minQuantity || preset.quantity > book.maxQuantity) {
      return { ok: false, message: 'Credit package preset is outside the supported quantity range' };
    }
  }

  return { ok: true };
}

export function presentCreditBook(book: CreditPriceBookConfig): CreditCataloguePresentation {
  const validation = validateCreditPriceBook(book);
  if (!validation.ok) {
    throw new PricingConfigurationError('INVALID_CREDIT_TIER', validation.message);
  }

  const tiers = book.tiers
    .slice()
    .sort((a, b) => a.minQuantity - b.minQuantity)
    .map((tier) => ({
      minQuantity: tier.minQuantity,
      maxQuantity: tier.maxQuantity,
      unitPriceCents: Math.ceil((book.baseUnitPriceCents * (10_000 - tier.unitDiscountBps)) / 10_000),
      discountBps: tier.unitDiscountBps,
      label: tier.label,
    }));

  return {
    priceBookId: book.id,
    version: book.version,
    currency: book.currency,
    region: book.region,
    baseUnitPriceCents: book.baseUnitPriceCents,
    minQuantity: book.minQuantity,
    maxQuantity: book.maxQuantity,
    quantityStep: book.quantityStep,
    tiers,
    presets: book.presets
      .slice()
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((preset) => {
        const quote = quoteCreditPurchase(book, preset.quantity);
        return {
          quantity: preset.quantity,
          label: preset.label,
          isFeatured: preset.isFeatured === true,
          totalCents: quote.totalCents,
          unitPriceCents: quote.unitPriceCents,
          discountBps: quote.discountBps,
          savingsCents: quote.savingsCents,
        };
      }),
  };
}
