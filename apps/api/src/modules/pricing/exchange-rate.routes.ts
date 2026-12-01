import type { FastifyPluginAsync } from 'fastify';
import { exchangeRateService } from './exchange-rate.service.js';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import { authenticateUser } from '../auth/auth.service.js';
import { hasAdminRole } from '../account/account.service.js';
import { fetchAndStoreExchangeRates, getExchangeRateWithFallback } from './exchange-rate-fetch.service.js';

const exchangeRatePlugin: FastifyPluginAsync = async (fastify) => {
  // --- Get latest exchange rates ---
  fastify.get(
    '/latest',
    async (request, reply) => {
      const { baseCurrency = 'USD' } = request.query as { baseCurrency?: string };

      try {
        const rates = await exchangeRateService.getLatestRates(baseCurrency.toUpperCase());

        return reply.send({
          ok: true,
          requestId: request.id,
          baseCurrency: baseCurrency.toUpperCase(),
          rates,
          updatedAt: new Date().toISOString(),
        });
      } catch (err) {
        request.log.error({ err }, 'Failed to fetch exchange rates');
        return reply.status(500).send({
          ok: false,
          error: {
            code: 'EXCHANGE_RATE_ERROR',
            message: 'Failed to fetch exchange rates',
            status: 500,
          },
        });
      }
    }
  );

  // --- Get exchange rate for specific currency pair ---
  fastify.get(
    '/rate',
    async (request, reply) => {
      const { fromCurrency = 'USD', toCurrency } = request.query as {
        fromCurrency?: string;
        toCurrency: string;
      };

      if (!toCurrency) {
        return reply.status(400).send({
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'toCurrency query parameter is required.',
            status: 400,
          },
        });
      }

      try {
        const rate = await exchangeRateService.getRate(
          fromCurrency.toUpperCase(),
          toCurrency.toUpperCase()
        );

        return reply.send({
          ok: true,
          fromCurrency: fromCurrency.toUpperCase(),
          toCurrency: toCurrency.toUpperCase(),
          rate,
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        request.log.error({ err }, 'Failed to fetch exchange rate');
        return reply.status(500).send({
          ok: false,
          error: {
            code: 'EXCHANGE_RATE_ERROR',
            message: 'Failed to fetch exchange rate',
            status: 500,
          },
        });
      }
    }
  );

  // --- Convert amount between currencies ---
  fastify.post(
    '/convert',
    {
      schema: {
        body: {
          type: 'object',
          required: ['amount', 'fromCurrency', 'toCurrency'],
          properties: {
            amount: { type: 'number', minimum: 0 },
            fromCurrency: { type: 'string', minLength: 3, maxLength: 3 },
            toCurrency: { type: 'string', minLength: 3, maxLength: 3 },
          },
        },
      },
    },
    async (request, reply) => {
      const { amount, fromCurrency, toCurrency } = request.body as {
        amount: number;
        fromCurrency: string;
        toCurrency: string;
      };

      if (amount < 0) {
        return reply.status(400).send({
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Amount must be non-negative.',
            status: 400,
          },
        });
      }

      if (fromCurrency === toCurrency) {
        return reply.send({
          ok: true,
          amount,
          fromCurrency: fromCurrency.toUpperCase(),
          toCurrency: toCurrency.toUpperCase(),
          rate: 1,
          convertedAmount: amount,
          isLive: false,
          rateTimestamp: new Date().toISOString(),
        });
      }

      try {
        const result = await exchangeRateService.convertWithMetadata(
          amount,
          fromCurrency.toUpperCase(),
          toCurrency.toUpperCase()
        );

        return reply.send({
          ok: true,
          requestId: request.id,
          ...result,
        });
      } catch (err) {
        request.log.error({ err }, 'Currency conversion failed');
        return reply.status(500).send({
          ok: false,
          error: {
            code: 'CONVERSION_ERROR',
            message: 'Currency conversion failed',
            status: 500,
          },
        });
      }
    }
  );

  // --- Get historical exchange rate ---
  fastify.get(
    '/historical',
    async (request, reply) => {
      const { fromCurrency = 'USD', toCurrency, date } = request.query as {
        fromCurrency?: string;
        toCurrency: string;
        date: string; // YYYY-MM-DD
      };

      if (!toCurrency || !date) {
        return reply.status(400).send({
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'toCurrency and date (YYYY-MM-DD) are required.',
            status: 400,
          },
        });
      }

      try {
        const rate = await exchangeRateService.getHistoricalRate(
          fromCurrency.toUpperCase(),
          toCurrency.toUpperCase(),
          date
        );

        return reply.send({
          ok: true,
          fromCurrency: fromCurrency.toUpperCase(),
          toCurrency: toCurrency.toUpperCase(),
          date,
          rate,
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        request.log.error({ err }, 'Failed to fetch historical rate');
        return reply.status(500).send({
          ok: false,
          error: {
            code: 'HISTORICAL_RATE_ERROR',
            message: 'Failed to fetch historical exchange rate',
            status: 500,
          },
        });
      }
    }
  );

  // --- Fetch and store exchange rates from Frankfurter (admin only) ---
  fastify.post(
    '/rates/fetch',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      const authHeader = request.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 },
        });
      }

      const accessToken = authHeader.substring(7);
      const user = await authenticateUser(accessToken);
      if (!user) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 },
        });
      }

      const adminClient = getSupabaseAdmin();
      if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
        return reply.status(403).send({
          ok: false,
          requestId,
          error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
        });
      }

      try {
        const body = request.body as { ttlHours?: number } | undefined;
        const result = await fetchAndStoreExchangeRates(adminClient, user.id, {
          ttlHours: body?.ttlHours ?? 24,
        });
        return reply.send({
          ok: true,
          requestId,
          fetched: result.fetched,
          failed: result.failed,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'exchange rate fetch error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'EXCHANGE_RATE_FETCH_ERROR', message: 'Failed to fetch exchange rates.', status: 500 },
        });
      }
    }
  );

  // --- Get best available rate for a currency pair (with live fetch fallback) ---
  fastify.get(
    '/rates/:baseCurrency/:targetCurrency',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { baseCurrency, targetCurrency } = request.params as { baseCurrency: string; targetCurrency: string };

      const authHeader = request.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 },
        });
      }

      const accessToken = authHeader.substring(7);
      const user = await authenticateUser(accessToken);
      if (!user) {
        return reply.status(401).send({
          ok: false,
          requestId,
          error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 },
        });
      }

      try {
        const adminClient = getSupabaseAdmin();
        const rate = await getExchangeRateWithFallback(adminClient, baseCurrency, targetCurrency, {
          allowLiveFetch: true,
        });
        if (!rate) {
          return reply.status(404).send({
            ok: false,
            requestId,
            error: { code: 'RATE_NOT_FOUND', message: 'No exchange rate available for this currency pair.', status: 404 },
          });
        }
        return reply.send({ ok: true, requestId, ...rate });
      } catch (err) {
        request.log.error({ requestId, err }, 'exchange rate lookup error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'EXCHANGE_RATE_LOOKUP_ERROR', message: 'Unable to look up exchange rate.', status: 500 },
        });
      }
    }
  );
};

export default exchangeRatePlugin;