import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import {
  PricingConfigurationError,
  presentCreditBook,
  quoteCreditPurchase,
  validateCreditPriceBook,
  type CreditCataloguePresentation,
  type CreditPriceBookConfig,
  type CreditQuote,
} from './pricing-catalogue.js';

/**
 * Server-authoritative credit catalogue.
 *
 * A credit price book is stored in the database and versioned. The API never
 * accepts a client-supplied price, unit price, or total. It accepts a quantity,
 * reloads the active book, and computes the quote with integer arithmetic.
 *
 * When no active book exists the catalogue is empty and checkout is unavailable.
 * The service never falls back to a synthesized price.
 */

export const CREDIT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Missing-schema errors mean optional commercial configuration has not been
 * deployed yet. They must never surface as a 500 to the pricing page.
 */
export function isMissingPricingSchema(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  return e.code === 'PGRST205' || e.code === '42P01' || e.code === '42703' ||
    String(e.message ?? '').includes('schema cache') ||
    String(e.message ?? '').includes('does not exist');
}

const lastKnownGoodCreditCatalogue = new Map<
  string,
  { value: CreditCataloguePresentation; retrievedAt: string }
>();

const cacheKey = (region: string, currency: string) =>
  `${region.toUpperCase()}:${currency.toUpperCase()}`;

export function getLastKnownGoodCreditCatalogue(region: string, currency: string) {
  const entry = lastKnownGoodCreditCatalogue.get(cacheKey(region, currency));
  if (!entry || Date.now() - Date.parse(entry.retrievedAt) > CREDIT_CACHE_TTL_MS) return null;
  return { ...entry.value, retrievedAt: entry.retrievedAt };
}

type BookRow = {
  id: string;
  region: string;
  currency: string;
  version: number;
  base_unit_price_cents: number;
  min_quantity: number;
  max_quantity: number;
  quantity_step: number;
};

type TierRow = {
  price_book_id: string;
  min_quantity: number;
  max_quantity: number | null;
  unit_discount_bps: number;
  label: string | null;
};

type PresetRow = {
  price_book_id: string;
  quantity: number;
  label: string | null;
  is_featured: boolean;
  sort_order: number;
};

async function findActiveBook(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  region: string,
  currency: string,
): Promise<BookRow | null> {
  const normalizedRegion = region.toUpperCase();
  const normalizedCurrency = currency.toUpperCase();

  // Prefer a region-specific book, then fall back to GLOBAL.
  for (const candidateRegion of [normalizedRegion, 'GLOBAL']) {
    const { data, error } = await adminClient
      .from('credit_price_books')
      .select('id, region, currency, version, base_unit_price_cents, min_quantity, max_quantity, quantity_step')
      .eq('region', candidateRegion)
      .eq('currency', normalizedCurrency)
      .eq('is_active', true)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      if (isMissingPricingSchema(error)) return null;
      throw error;
    }
    if (data) return data as BookRow;
  }

  return null;
}

export async function loadBookConfig(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  row: BookRow,
): Promise<CreditPriceBookConfig> {
  const [{ data: tierRows, error: tierError }, { data: presetRows, error: presetError }] =
    await Promise.all([
      adminClient
        .from('credit_price_tiers')
        .select('price_book_id, min_quantity, max_quantity, unit_discount_bps, label')
        .eq('price_book_id', row.id)
        .order('min_quantity', { ascending: true }),
      adminClient
        .from('credit_package_presets')
        .select('price_book_id, quantity, label, is_featured, sort_order')
        .eq('price_book_id', row.id)
        .order('sort_order', { ascending: true }),
    ]);

  if (tierError) throw tierError;
  if (presetError) throw presetError;

  return {
    id: row.id,
    region: row.region,
    currency: row.currency,
    version: row.version,
    baseUnitPriceCents: Number(row.base_unit_price_cents),
    minQuantity: Number(row.min_quantity),
    maxQuantity: Number(row.max_quantity),
    quantityStep: Number(row.quantity_step),
    tiers: ((tierRows ?? []) as TierRow[]).map((tier) => ({
      minQuantity: Number(tier.min_quantity),
      maxQuantity: tier.max_quantity === null ? null : Number(tier.max_quantity),
      unitDiscountBps: Number(tier.unit_discount_bps),
      label: tier.label ?? undefined,
    })),
    presets: ((presetRows ?? []) as PresetRow[]).map((preset) => ({
      quantity: Number(preset.quantity),
      label: preset.label ?? undefined,
      isFeatured: preset.is_featured,
      sortOrder: Number(preset.sort_order),
    })),
  };
}

export type CreditCatalogueResult = {
  available: boolean;
  reason?: string;
  priceBook: CreditCataloguePresentation | null;
  checkoutAvailable: boolean;
  source: 'live' | 'cache';
  retrievedAt: string;
};

/**
 * Load and validate the active credit catalogue for a region/currency.
 * Throws on malformed configuration so an invalid book is never presented as
 * purchasable.
 */
export async function getCreditCatalogue(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  region: string,
  currency: string,
): Promise<CreditCatalogueResult> {
  const row = await findActiveBook(adminClient, region, currency);
  if (!row) {
    return {
      available: false,
      reason: 'NO_ACTIVE_CREDIT_PRICE_BOOK',
      priceBook: null,
      checkoutAvailable: false,
      source: 'live',
      retrievedAt: new Date().toISOString(),
    };
  }

  let config: CreditPriceBookConfig;
  try {
    config = await loadBookConfig(adminClient, row);
  } catch (error) {
    if (isMissingPricingSchema(error)) {
      return {
        available: false,
        reason: 'CREDIT_PRICING_NOT_CONFIGURED',
        priceBook: null,
        checkoutAvailable: false,
        source: 'live',
        retrievedAt: new Date().toISOString(),
      };
    }
    throw error;
  }

  const validation = validateCreditPriceBook(config);
  if (!validation.ok) {
    // Fail closed without breaking the public page. No price is invented and
    // checkout stays disabled until an administrator fixes the book.
    return {
      available: false,
      reason: `INVALID_CREDIT_PRICE_BOOK: ${validation.message}`,
      priceBook: null,
      checkoutAvailable: false,
      source: 'live',
      retrievedAt: new Date().toISOString(),
    };
  }

  const priceBook = presentCreditBook(config);
  const retrievedAt = new Date().toISOString();
  lastKnownGoodCreditCatalogue.set(cacheKey(config.region, config.currency), {
    value: priceBook,
    retrievedAt,
  });

  return {
    available: true,
    priceBook,
    checkoutAvailable: true,
    source: 'live',
    retrievedAt,
  };
}

export type CreditQuoteResult =
  | { ok: true; quote: CreditQuote; priceBook: CreditPriceBookConfig }
  | { ok: false; code: string; message: string };

/**
 * Recompute a quote from the active server-side book. The returned price book
 * is the immutable snapshot used to create the checkout intent.
 */
export async function quoteCreditPurchaseFromDb(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  region: string,
  currency: string,
  quantity: number,
): Promise<CreditQuoteResult> {
  const row = await findActiveBook(adminClient, region, currency);
  if (!row) {
    return {
      ok: false,
      code: 'CREDIT_CATALOGUE_UNAVAILABLE',
      message: 'No active credit price book is configured for this region and currency.',
    };
  }

  try {
    const config = await loadBookConfig(adminClient, row);
    const quote = quoteCreditPurchase(config, quantity);
    return { ok: true, quote, priceBook: config };
  } catch (error) {
    if (isMissingPricingSchema(error)) {
      return {
        ok: false,
        code: 'CREDIT_PRICING_NOT_CONFIGURED',
        message: 'Credit pricing is not configured for this region yet.',
      };
    }
    if (error instanceof PricingConfigurationError) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }
}
