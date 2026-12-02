import type { FastifyPluginAsync } from 'fastify';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import {
  getSupportedCountryCurrencies,
  getCurrenciesForCountry,
  getCurrencyConfig,
  getPlanPricingByCountry,
  getLastKnownGoodPlanPricing,
} from './country-pricing.service.js';
import {
  getCreditCatalogue,
  getLastKnownGoodCreditCatalogue,
  quoteCreditPurchaseFromDb,
} from './credit-pricing.service.js';
import { authenticateUser } from '../auth/auth.service.js';
import { getLogger } from '../../lib/logger.js';
import {
  defaultBillingCountry,
  extractGeoCountry,
  geoHeadersAreTrusted,
  normalizeCountryCode,
  resolveBillingCountry,
} from './country-resolution.service.js';

/** Read the persisted billing country for an authenticated user, if available. */
async function readAccountCountry(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
): Promise<string | null> {
  try {
    const { data, error } = await adminClient
      .from('profiles')
      .select('billing_country')
      .eq('id', userId)
      .maybeSingle();
    if (error && error.code !== '42703') return null;
    if (!error && data) return normalizeCountryCode((data as { billing_country?: unknown }).billing_country);
  } catch {
    // Migration 0021 may not be applied yet; account country is optional.
  }
  return null;
}

const pricingPlugin: FastifyPluginAsync = async (fastify) => {
  // --- Resolve billing country for anonymous AND authenticated visitors ---
  fastify.get(
    '/resolve',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const query = request.query as { country?: unknown } | undefined;
      const explicitCountry = normalizeCountryCode(query?.country);

      // Only trust edge headers when deployment opts in behind a trusted proxy.
      const geoCountry = extractGeoCountry(
        request.headers as Record<string, unknown>,
        geoHeadersAreTrusted(),
      );

      let accountCountry: string | null = null;
      const authHeader = request.headers.authorization;
      if (authHeader?.startsWith('Bearer ')) {
        const user = await authenticateUser(authHeader.substring(7));
        if (user) accountCountry = await readAccountCountry(getSupabaseAdmin(), user.id);
      }

      const resolution = resolveBillingCountry({
        explicitCountry,
        accountCountry,
        geoCountry,
        defaultCountry: defaultBillingCountry(),
      });

      return reply.send({
        ok: true,
        requestId,
        ...resolution,
        trustGeoHeaders: geoHeadersAreTrusted(),
      });
    }
  );

  // --- Get supported country-currency combinations ---
  fastify.get(
    '/countries',
    async (_request, reply) => {
      const requestId = _request.id ?? 'unknown';
      const countries = getSupportedCountryCurrencies();

      return reply.send({
        ok: true,
        requestId,
        countries,
      });
    }
  );

  // --- Get currencies for a country ---
  fastify.get(
    '/countries/:country/currencies',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { country } = request.params as { country: string };

      const currencies = getCurrenciesForCountry(country.toUpperCase());

      return reply.send({
        ok: true,
        requestId,
        country: country.toUpperCase(),
        currencies,
      });
    }
  );

  // --- Get plan pricing for a country-currency ---
  fastify.get(
    '/plans',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      const { country, currency } = request.query as {
        country?: string;
        currency?: string;
      };

      if (!country || !currency) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'country and currency query parameters are required.',
            status: 400,
          },
        });
      }

      try {
        const adminClient = getSupabaseAdmin();
        const result = await getPlanPricingByCountry(
          adminClient,
          country.toUpperCase(),
          currency.toUpperCase(),
        );

        return reply.send({
          ok: true,
          requestId,
          source: 'live',
          retrievedAt: new Date().toISOString(),
          checkoutAvailable: result.plans.length > 0,
          country: result.country,
          currency: result.currency,
          currencySymbol: result.currencySymbol,
          currencyExponent: result.currencyExponent,
          plans: result.plans,
        });
      } catch (err) {
        const cached = getLastKnownGoodPlanPricing(country.toUpperCase(), currency.toUpperCase());
        if (cached) {
          getLogger().warn({ requestId, country, currency }, 'serving last-known-good pricing for display; checkout remains disabled');
          return reply.send({
            ok: true,
            requestId,
            source: 'cache',
            retrievedAt: cached.retrievedAt,
            checkoutAvailable: false,
            country: cached.country,
            currency: cached.currency,
            currencySymbol: cached.currencySymbol,
            currencyExponent: cached.currencyExponent,
            plans: cached.plans,
          });
        }
        getLogger().error({ requestId, country, currency, err }, 'pricing by country error');
        return reply.status(503).send({
          ok: false,
          requestId,
          error: {
            code: 'PRICING_UNAVAILABLE',
            message: 'Pricing is temporarily unavailable.',
            status: 503,
          },
        });
      }
    }
  );

  // --- Get the active credit catalogue for a region-currency ---
  fastify.get(
    '/credits',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { country, currency } = request.query as { country?: string; currency?: string };

      if (!country || !currency) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'country and currency query parameters are required.',
            status: 400,
          },
        });
      }

      const normalizedCountry = country.toUpperCase();
      const normalizedCurrency = currency.toUpperCase();
      if (!getCurrencyConfig(normalizedCountry, normalizedCurrency)) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'UNSUPPORTED_REGION',
            message: 'That country and currency combination is not supported.',
            status: 400,
          },
        });
      }

      try {
        const adminClient = getSupabaseAdmin();
        const result = await getCreditCatalogue(adminClient, normalizedCountry, normalizedCurrency);
        return reply.send({
          ok: true,
          requestId,
          source: 'live',
          retrievedAt: result.retrievedAt,
          checkoutAvailable: result.checkoutAvailable,
          region: normalizedCountry,
          currency: normalizedCurrency,
          priceBook: result.priceBook,
          reason: result.reason,
        });
      } catch (err) {
        const cached = getLastKnownGoodCreditCatalogue(normalizedCountry, normalizedCurrency);
        if (cached) {
          getLogger().warn(
            { requestId, country: normalizedCountry, currency: normalizedCurrency },
            'serving last-known-good credit catalogue for display; checkout remains disabled',
          );
          return reply.send({
            ok: true,
            requestId,
            source: 'cache',
            retrievedAt: cached.retrievedAt,
            checkoutAvailable: false,
            region: normalizedCountry,
            currency: normalizedCurrency,
            priceBook: cached,
          });
        }
        getLogger().error(
          { requestId, country: normalizedCountry, currency: normalizedCurrency, err },
          'credit catalogue lookup failed',
        );
        return reply.status(503).send({
          ok: false,
          requestId,
          error: {
            code: 'CREDIT_PRICING_UNAVAILABLE',
            message: 'Credit pricing is temporarily unavailable.',
            status: 503,
          },
        });
      }
    }
  );

  // --- Quote a credit quantity (server-authoritative) ---
  fastify.post(
    '/credits/quote',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const body = request.body as { country?: unknown; currency?: unknown; quantity?: unknown } | null;
      const country = typeof body?.country === 'string' ? body.country.toUpperCase() : '';
      const currency = typeof body?.currency === 'string' ? body.currency.toUpperCase() : '';
      const quantity = typeof body?.quantity === 'number' ? body.quantity : NaN;

      if (!country || !currency || !Number.isSafeInteger(quantity) || quantity <= 0) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'country, currency and a positive integer quantity are required.',
            status: 400,
          },
        });
      }
      if (!getCurrencyConfig(country, currency)) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'UNSUPPORTED_REGION',
            message: 'That country and currency combination is not supported.',
            status: 400,
          },
        });
      }

      try {
        const adminClient = getSupabaseAdmin();
        const result = await quoteCreditPurchaseFromDb(adminClient, country, currency, quantity);
        if (!result.ok) {
          const status = result.code === 'UNSUPPORTED_CREDIT_QUANTITY' || result.code === 'INVALID_CREDIT_QUANTITY'
            ? 400
            : 503;
          return reply.status(status).send({
            ok: false,
            requestId,
            error: { code: result.code, message: result.message, status },
          });
        }
        return reply.send({
          ok: true,
          requestId,
          source: 'live',
          checkoutAvailable: true,
          region: country,
          currency,
          quote: result.quote,
        });
      } catch (err) {
        getLogger().error({ requestId, country, currency, err }, 'credit quote error');
        return reply.status(503).send({
          ok: false,
          requestId,
          error: {
            code: 'CREDIT_QUOTE_UNAVAILABLE',
            message: 'Credit quote could not be computed right now.',
            status: 503,
          },
        });
      }
    }
  );

  // --- Detect user country ---
  fastify.get(
    '/detect',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing or invalid authorization header.',
            status: 401,
          },
        });
      }

      const accessToken = authHeader.substring(7);
      const user = await authenticateUser(accessToken);
      if (!user) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or expired session.',
            status: 401,
          },
        });
      }

      const query = request.query as { country?: unknown } | undefined;
      const explicitCountry = normalizeCountryCode(query?.country);
      const geoCountry = extractGeoCountry(
        request.headers as Record<string, unknown>,
        geoHeadersAreTrusted(),
      );
      const accountCountry = await readAccountCountry(getSupabaseAdmin(), user.id);
      const resolution = resolveBillingCountry({
        explicitCountry,
        accountCountry,
        geoCountry,
        defaultCountry: defaultBillingCountry(),
      });

      return reply.send({
        ok: true,
        requestId,
        country: resolution.country,
        currency: resolution.currency ?? 'USD',
        currencySymbol: resolution.currencySymbol ?? '$',
        detectedBy: resolution.detectedBy,
        isSupported: resolution.isSupported,
        availableCurrencies: resolution.availableCurrencies,
      });
    }
  );
};

export default pricingPlugin;
