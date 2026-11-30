import type { FastifyPluginAsync } from 'fastify';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import {
  getSupportedCountryCurrencies,
  getCurrenciesForCountry,
  getCurrencyConfig,
  detectCountry,
  getPlanPricingByCountry,
  getLastKnownGoodPlanPricing,
} from './country-pricing.service.js';
import {
  getCreditCatalogue,
  getLastKnownGoodCreditCatalogue,
  quoteCreditPurchaseFromDb,
} from './credit-pricing.service.js';
import { authenticateUser } from '../auth/auth.service.js';

const pricingPlugin: FastifyPluginAsync = async (fastify) => {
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
          checkoutAvailable: true,
          country: result.country,
          currency: result.currency,
          currencySymbol: result.currencySymbol,
          currencyExponent: result.currencyExponent,
          plans: result.plans,
        });
      } catch (err) {
        const cached = getLastKnownGoodPlanPricing(country.toUpperCase(), currency.toUpperCase());
        if (cached) {
          request.log.warn({ requestId, country, currency }, 'serving last-known-good pricing for display; checkout remains disabled');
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
        request.log.error({ requestId, err }, 'pricing by country error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'PRICING_ERROR',
            message: err instanceof Error ? err.message : 'Pricing lookup failed.',
            status: 500,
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
          request.log.warn(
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
        request.log.error({ requestId, err }, 'credit catalogue error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'CREDIT_PRICING_ERROR',
            message: err instanceof Error ? err.message : 'Credit pricing lookup failed.',
            status: 500,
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
        request.log.error({ requestId, err }, 'credit quote error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'CREDIT_QUOTE_ERROR',
            message: 'Credit quote could not be computed.',
            status: 500,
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

      // Check for geolocation header (set by proxy/CDN)
      const geoCountry = (request.headers['cf-ipcountry'] as string) ||
        (request.headers['x-vercel-ip-country'] as string) ||
        undefined;

      // For now, default to NG (Nigeria) since Paystack is a Nigerian provider
      // User preference would be stored in their profile in a future phase
      const { country: detectedCountry, detectedBy } = detectCountry(
        undefined,
        geoCountry,
        'NG',
      );

      // Get currency config for detected country (first supported currency)
      const currencies = getCurrenciesForCountry(detectedCountry);
      const primaryCurrency = currencies[0]?.currency ?? 'USD';
      const currencyConfig = getCurrenciesForCountry(detectedCountry).find(
        (c) => c.currency === primaryCurrency,
      );

      return reply.send({
        ok: true,
        requestId,
        country: detectedCountry,
        currency: primaryCurrency,
        currencySymbol: currencyConfig?.currencySymbol ?? '$',
        detectedBy,
      });
    }
  );
};

export default pricingPlugin;
