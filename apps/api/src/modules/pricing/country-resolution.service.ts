/**
 * Authoritative billing-country resolution.
 *
 * Precedence (highest first):
 *   1. Explicit customer selection (country selector / preference cookie).
 *   2. Persisted account billing country (authenticated users).
 *   3. Trusted edge geolocation header.
 *   4. Configured default country.
 *
 * Never use citizenship/nationality. Never log or expose precise IP data.
 * Edge headers are only trusted when the deployment explicitly enables them;
 * a browser can otherwise forge `cf-ipcountry`/`x-vercel-ip-country`.
 */

import {
  COUNTRY_CURRENCIES,
  getCurrenciesForCountry,
  type CountryCode,
  type CountryCurrencyConfig,
} from './country-pricing.service.js';

export type CountrySource = 'explicit' | 'account' | 'geolocation' | 'default';

export interface BillingCountryResolution {
  country: CountryCode;
  currency: string | null;
  currencySymbol: string | null;
  currencyExponent: number | null;
  detectedBy: CountrySource;
  isSupported: boolean;
  availableCurrencies: CountryCurrencyConfig[];
}

export interface ResolveCountryOptions {
  explicitCountry?: string | null;
  accountCountry?: string | null;
  geoCountry?: string | null;
  defaultCountry?: string;
  trustGeoHeaders?: boolean;
}

const ISO_COUNTRY = /^[A-Z]{2}$/;
const UNKNOWN_GEO_COUNTRIES = new Set(['XX', 'ZZ', 'T1']);

/** Normalise and validate an ISO-3166 alpha-2 country code. */
export function normalizeCountryCode(value: unknown): CountryCode | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return ISO_COUNTRY.test(normalized) ? normalized : null;
}

/** Is this country configured for regional pricing? */
export function isSupportedCountry(country: CountryCode): boolean {
  return COUNTRY_CURRENCIES.some((entry) => entry.country === country);
}

/**
 * Extract a country from edge-injected headers. Returns null unless the
 * deployment opts into trusting them, and only accepts plausible ISO codes.
 */
export function extractGeoCountry(
  headers: Record<string, unknown> | undefined,
  trustGeoHeaders: boolean,
): CountryCode | null {
  if (!trustGeoHeaders || !headers) return null;
  const candidates = ['cf-ipcountry', 'x-vercel-ip-country', 'x-country-code'];
  for (const name of candidates) {
    const raw = headers[name] ?? headers[name.toLowerCase()];
    const country = normalizeCountryCode(raw);
    if (country && !UNKNOWN_GEO_COUNTRIES.has(country)) return country;
  }
  return null;
}

/** Should edge headers be trusted? Off by default; enable behind a trusted proxy. */
export function geoHeadersAreTrusted(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.TRUST_GEO_HEADERS === 'true';
}

/** Configured fallback market. Never invent a price for an unsupported market. */
export function defaultBillingCountry(env: NodeJS.ProcessEnv = process.env): CountryCode {
  const configured = normalizeCountryCode(env.DEFAULT_BILLING_COUNTRY);
  return configured && isSupportedCountry(configured) ? configured : 'NG';
}

/**
 * Resolve the billing country. Unsupported explicit/account values are
 * reported with `isSupported: false` rather than silently replaced by a
 * different market's prices.
 */
export function resolveBillingCountry(options: ResolveCountryOptions): BillingCountryResolution {
  const explicit = normalizeCountryCode(options.explicitCountry);
  const account = normalizeCountryCode(options.accountCountry);
  const geo = normalizeCountryCode(options.geoCountry);
  const fallback = normalizeCountryCode(options.defaultCountry) ?? 'NG';

  let country: CountryCode;
  let detectedBy: CountrySource;

  if (explicit) {
    country = explicit;
    detectedBy = 'explicit';
  } else if (account) {
    country = account;
    detectedBy = 'account';
  } else if (geo && !UNKNOWN_GEO_COUNTRIES.has(geo)) {
    country = geo;
    detectedBy = 'geolocation';
  } else {
    country = fallback;
    detectedBy = 'default';
  }

  const availableCurrencies = getCurrenciesForCountry(country);
  const primary = availableCurrencies[0] ?? null;
  return {
    country,
    currency: primary?.currency ?? null,
    currencySymbol: primary?.currencySymbol ?? null,
    currencyExponent: primary?.currencyExponent ?? null,
    detectedBy,
    isSupported: isSupportedCountry(country),
    availableCurrencies,
  };
}
