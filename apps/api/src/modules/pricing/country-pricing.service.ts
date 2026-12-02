import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import {
  PricingConfigurationError,
  validateSubscriptionOfferSet,
} from './pricing-catalogue.js';

/**
 * Country-aware pricing service.
 *
 * Supports multi-currency pricing based on user's country.
 * Countries and their supported currencies are explicitly configured -
 * no automatic currency conversion or exchange rates.
 *
 * Supported countries and currencies (Paystack merchant markets):
 * - Nigeria (NG): NGN, USD
 * - South Africa (ZA): ZAR
 * - Ghana (GH): GHS
 * - Kenya (KE): KES, USD
 *
 * Currency exponents for Paystack (smallest currency unit):
 * - NGN: 2 (kobo)
 * - USD: 2 (cents)
 * - ZAR: 2 (cents)
 * - GHS: 2 (pesewas)
 * - KES: 2 (cents)
 */

export type CountryCode = string;
export type CurrencyCode = string;

export interface CountryCurrencyConfig {
  country: CountryCode;
  countryName: string;
  currency: CurrencyCode;
  currencySymbol: string;
  currencyExponent: number;
  isSupported: boolean;
}

export interface CountryPlanPricing {
  country: CountryCode;
  currency: CurrencyCode;
  currencySymbol: string;
  currencyExponent: number;
  plans: Array<{
    planId: string;
    planName: string;
    planFamily: string;
    description?: string;
    currency: string;
    amountCents: number;
    billingInterval: 'weekly' | 'monthly' | 'yearly';
    isAvailable: boolean;
    tier: string;
    maxSessionSeconds: number | null;
    includedUsageSeconds: number | null;
    modelUsageMultipliers: Record<string, number> | null;
    creditsPurchasable: boolean;
    priceVersion: string | null;
    pricingMode: 'manual_regional_override' | 'automatic_conversion';
  }>;
}

const PRICING_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const lastKnownGoodPricing = new Map<string, { value: CountryPlanPricing; retrievedAt: string }>();
const pricingKey = (country: string, currency: string) => `${country.toUpperCase()}:${currency.toUpperCase()}`;

/** Return a recent in-process offer snapshot for display only; callers must never authorize checkout from it. */
export function getLastKnownGoodPlanPricing(country: CountryCode, currency: CurrencyCode) {
  const entry = lastKnownGoodPricing.get(pricingKey(country, currency));
  if (!entry || Date.now() - Date.parse(entry.retrievedAt) > PRICING_CACHE_TTL_MS) return null;
  return { ...entry.value, retrievedAt: entry.retrievedAt };
}

/**
 * Configured country-currency mappings.
 * These are the currencies the Veyra merchant account can accept
 * through Paystack. Actual availability depends on Paystack activation.
 */
export const COUNTRY_CURRENCIES: CountryCurrencyConfig[] = [
  { country: 'NG', countryName: 'Nigeria', currency: 'NGN', currencySymbol: '₦', currencyExponent: 2, isSupported: true },
  { country: 'NG', countryName: 'Nigeria', currency: 'USD', currencySymbol: '$', currencyExponent: 2, isSupported: true },
  { country: 'ZA', countryName: 'South Africa', currency: 'ZAR', currencySymbol: 'R', currencyExponent: 2, isSupported: true },
  { country: 'GH', countryName: 'Ghana', currency: 'GHS', currencySymbol: '₵', currencyExponent: 2, isSupported: true },
  { country: 'KE', countryName: 'Kenya', currency: 'KES', currencySymbol: 'KSh', currencyExponent: 2, isSupported: true },
  { country: 'KE', countryName: 'Kenya', currency: 'USD', currencySymbol: '$', currencyExponent: 2, isSupported: true },
] as const;

/**
 * Get all supported country-currency combinations.
 */
export function getSupportedCountryCurrencies(): CountryCurrencyConfig[] {
  return COUNTRY_CURRENCIES.filter((c) => c.isSupported);
}

/**
 * Get currencies supported for a specific country.
 */
export function getCurrenciesForCountry(country: CountryCode): CountryCurrencyConfig[] {
  return COUNTRY_CURRENCIES.filter((c) => c.country === country && c.isSupported);
}

/**
 * Get currency config for a country-currency pair.
 */
export function getCurrencyConfig(country: CountryCode, currency: CurrencyCode): CountryCurrencyConfig | null {
  return COUNTRY_CURRENCIES.find((c) => c.country === country && c.currency === currency && c.isSupported) ?? null;
}

/**
 * Convert amount from major units to minor units (e.g., dollars to cents).
 * Uses the currency's exponent.
 */
export function toMinorUnits(amount: number, currencyExponent: number): number {
  return Math.round(amount * Math.pow(10, currencyExponent));
}

/**
 * Convert amount from minor units to major units (e.g., cents to dollars).
 */
export function fromMinorUnits(amount: number, currencyExponent: number): number {
  return amount / Math.pow(10, currencyExponent);
}

/**
 * Detect user country from various sources.
 * Priority: user preference > geolocation header > default
 */
export function detectCountry(
  userCountry?: string,
  geoCountry?: string,
  defaultCountry: CountryCode = 'NG',
): { country: CountryCode; detectedBy: 'user_preference' | 'geolocation' | 'default' } {
  if (userCountry && COUNTRY_CURRENCIES.some((c) => c.country === userCountry)) {
    return { country: userCountry, detectedBy: 'user_preference' };
  }
  if (geoCountry && COUNTRY_CURRENCIES.some((c) => c.country === geoCountry)) {
    return { country: geoCountry, detectedBy: 'geolocation' };
  }
  return { country: defaultCountry, detectedBy: 'default' };
}

/**
 * Get pricing for all plans in a specific country-currency.
 * Server-side only - queries the plans table.
 */
export async function getPlanPricingByCountry(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  country: CountryCode,
  currency: CurrencyCode,
): Promise<CountryPlanPricing> {
  const config = getCurrencyConfig(country, currency);
  if (!config) {
    throw new Error(`Currency ${currency} not supported for country ${country}`);
  }

  // Get all active plans with their prices. Allowance columns come from
  // migration 0019; fall back when that migration is not yet applied.
  const planColumns = (withAllowances: boolean) =>
    `id, name, family, description, device_limit, features${withAllowances
      ? ', max_session_seconds, included_usage_seconds, model_usage_multipliers, credits_purchasable, region_restricted, available_regions'
      : ''}`;

  type PlanRow = {
    id: string;
    name: string;
    family: string;
    description: string | null;
    max_session_seconds?: number | null;
    included_usage_seconds?: number | null;
    model_usage_multipliers?: Record<string, number> | null;
    credits_purchasable?: boolean | null;
  };

  let { data: plans, error } = await adminClient
    .from('plans')
    .select(planColumns(true))
    .eq('is_active', true)
    .eq('is_dev_fixture', false)
    .eq('family', 'cloud')
    .eq('is_published', true);

  if (error && (error.code === '42703' || String(error.message).includes('is_published') || String(error.message).includes('max_session_seconds'))) {
    // Graceful fallback for databases before migrations 0013/0019.
    const fallbackPlans = await adminClient
      .from('plans')
      .select(planColumns(false))
      .eq('is_active', true)
      .eq('is_dev_fixture', false)
      .eq('family', 'cloud');
    plans = fallbackPlans.data;
    error = fallbackPlans.error;
  }

  if (error) throw error;

  // Return configured regional offers and an explicitly configured USD offer
  // only when the merchant market supports USD collection for this country.
  // USD is never converted from a regional amount; every offer carries its own
  // currency, and checkout always uses the listed currency.
  const allowUsd = getCurrencyConfig(country, 'USD') !== null && currency.toUpperCase() !== 'USD';
  let priceQuery = adminClient
    .from('plan_prices')
    .select('plan_id, price_cents, currency, billing_interval, is_active, updated_at, manual_regional_override')
    .in('currency', allowUsd ? [...new Set([currency, 'USD'])] : [currency])
    .eq('is_active', true)
    .gt('price_cents', 0);
  type PriceRow = {
    plan_id: string;
    price_cents: number;
    currency: string;
    billing_interval: string;
    is_active: boolean;
    updated_at?: string | null;
    manual_regional_override?: boolean | null;
  };

  let priceRows: PriceRow[] | null = null;
  const { data: initialPrices, error: priceError } = await priceQuery;
  if (priceError && (priceError.code === '42703' || String(priceError.message).includes('manual_regional_override'))) {
    const fallback = await adminClient
      .from('plan_prices')
      .select('plan_id, price_cents, currency, billing_interval, is_active')
      .in('currency', allowUsd ? [...new Set([currency, 'USD'])] : [currency])
      .eq('is_active', true)
      .gt('price_cents', 0);
    if (fallback.error) throw fallback.error;
    priceRows = (fallback.data ?? []) as PriceRow[];
  } else if (priceError) {
    throw priceError;
  } else {
    priceRows = (initialPrices ?? []) as PriceRow[];
  }

  const priceMap = new Map<string, PriceRow[]>();
  (priceRows ?? []).forEach((p) => {
    const entries = priceMap.get(p.plan_id) ?? [];
    entries.push(p);
    priceMap.set(p.plan_id, entries);
  });

  const planList = ((plans ?? []) as unknown as PlanRow[]).flatMap((p) => {
    const plan = p;
    return (priceMap.get(p.id) ?? [])
      .filter((price) => price.is_active && price.price_cents > 0)
      .map((price) => ({
        planId: p.id,
        planName: p.name,
        planFamily: p.family,
        description: p.description ?? undefined,
        currency: price.currency,
        amountCents: price.price_cents,
        billingInterval: price.billing_interval as 'weekly' | 'monthly' | 'yearly',
        isAvailable: true,
        tier: p.name,
        maxSessionSeconds: plan.max_session_seconds ?? null,
        includedUsageSeconds: plan.included_usage_seconds ?? null,
        modelUsageMultipliers: plan.model_usage_multipliers ?? null,
        creditsPurchasable: plan.credits_purchasable ?? true,
        priceVersion: price.updated_at ?? null,
        pricingMode: price.manual_regional_override === false ? 'automatic_conversion' as const : 'manual_regional_override' as const,
      }));
  });

  // No configured offer means no offer. Never synthesize a commercial price in code.

  // Enforce the server-authoritative commercial relationships per plan and
  // currency before any offer is exposed. An invalid configuration yields no
  // catalogue rather than a partial price list.
  const offerGroups = new Map<string, Array<{ interval: 'weekly' | 'monthly' | 'yearly'; amountCents: number; currency: string; isActive: boolean }>>();
  for (const offer of planList) {
    const key = `${offer.planId}:${offer.currency}`;
    const list = offerGroups.get(key) ?? [];
    list.push({
      interval: offer.billingInterval,
      amountCents: offer.amountCents,
      currency: offer.currency,
      isActive: offer.isAvailable,
    });
    offerGroups.set(key, list);
  }
  for (const [key, offers] of offerGroups) {
    const currencyForGroup = key.slice(key.lastIndexOf(':') + 1);
    const validation = validateSubscriptionOfferSet(offers, { currency: currencyForGroup });
    if (!validation.ok) {
      throw new PricingConfigurationError(validation.code, validation.message);
    }
  }

  const result: CountryPlanPricing = {
    country,
    currency,
    currencySymbol: config.currencySymbol,
    currencyExponent: config.currencyExponent,
    plans: planList,
  };
  lastKnownGoodPricing.set(pricingKey(country, currency), { value: result, retrievedAt: new Date().toISOString() });
  return result;
}
