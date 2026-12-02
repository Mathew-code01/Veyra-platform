import type { FastifyPluginAsync } from 'fastify';
import { exchangeRateService } from './exchange-rate.service.js';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import { authenticateUser } from '../auth/auth.service.js';
import { hasAdminRole } from '../account/account.service.js';
import { fetchAndStoreExchangeRates } from './exchange-rate-fetch.service.js';
import {
  fetchVerifiedRates,
  getVerifiedRate,
} from './verified-exchange-rate.service.js';

const exchangeRatePlugin: FastifyPluginAsync = async (fastify) => {
  // --- Latest verified rates (display only, never checkout authority) ---
  fastify.get(
    '/latest',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { baseCurrency = 'USD' } = request.query as { baseCurrency?: string };
      const base = baseCurrency.toUpperCase();

      try {
        const result = await fetchVerifiedRates(base);
        if (!result) {
          return reply.status(503).send({
            ok: false,
            requestId,
            error: {
              code: 'EXCHANGE_RATE_UNAVAILABLE',
              message: 'No verified exchange rate is currently available.',
              status: 503,
            },
          });
        }
        return reply.send({
          ok: true,
          requestId,
          baseCurrency: base,
          rates: result.rates,
          rateSource: result.source,
          rateTimestamp: result.rateTimestamp,
          updatedAt: new Date().toISOString(),
          isDisplayOnly: true,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'Failed to fetch verified exchange rates');
        return reply.status(503).send({
          ok: false,
          requestId,
          error: {
            code: 'EXCHANGE_RATE_UNAVAILABLE',
            message: 'No verified exchange rate is currently available.',
            status: 503,
          },
        });
      }
    }
  );

  // --- Verified rate for a specific currency pair (stored → live → stale) ---
  fastify.get(
    '/rate',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { fromCurrency = 'USD', toCurrency } = request.query as {
        fromCurrency?: string;
        toCurrency?: string;
      };

      if (!toCurrency) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'toCurrency query parameter is required.',
            status: 400,
          },
        });
      }

      const from = fromCurrency.toUpperCase();
      const to = toCurrency.toUpperCase();
      if (from === to) {
        return reply.send({
          ok: true,
          requestId,
          fromCurrency: from,
          toCurrency: to,
          rate: 1,
          source: 'identity',
          rateTimestamp: new Date().toISOString(),
          isStale: false,
          isDisplayOnly: true,
        });
      }

      try {
        const verified = await getVerifiedRate(getSupabaseAdmin(), from, to, {
          allowLiveFetch: true,
        });
        if (!verified) {
          return reply.status(503).send({
            ok: false,
            requestId,
            error: {
              code: 'EXCHANGE_RATE_UNAVAILABLE',
              message: 'No verified exchange rate is available for this currency pair.',
              status: 503,
            },
          });
        }
        return reply.send({
          ok: true,
          requestId,
          fromCurrency: from,
          toCurrency: to,
          rate: verified.rate,
          source: verified.source,
          rateTimestamp: verified.rateTimestamp,
          fetchedAt: verified.fetchedAt,
          expiresAt: verified.expiresAt,
          isStale: verified.isStale,
          isDisplayOnly: true,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'Verified exchange rate lookup failed');
        return reply.status(503).send({
          ok: false,
          requestId,
          error: {
            code: 'EXCHANGE_RATE_UNAVAILABLE',
            message: 'No verified exchange rate is available for this currency pair.',
            status: 503,
          },
        });
      }
    }
  );

  // --- Convert amount using the same verified rate metadata ---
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
      const requestId = request.id ?? 'unknown';
      const { amount, fromCurrency, toCurrency } = request.body as {
        amount: number;
        fromCurrency: string;
        toCurrency: string;
      };
      const from = fromCurrency.toUpperCase();
      const to = toCurrency.toUpperCase();

      if (from === to) {
        return reply.send({
          ok: true,
          requestId,
          amount,
          fromCurrency: from,
          toCurrency: to,
          rate: 1,
          convertedAmount: amount,
          source: 'identity',
          isStale: false,
          rateTimestamp: new Date().toISOString(),
          isDisplayOnly: true,
        });
      }

      try {
        const verified = await getVerifiedRate(getSupabaseAdmin(), from, to, {
          allowLiveFetch: true,
        });
        if (!verified) {
          return reply.status(503).send({
            ok: false,
            requestId,
            error: {
              code: 'EXCHANGE_RATE_UNAVAILABLE',
              message: 'No verified exchange rate is available for this currency pair.',
              status: 503,
            },
          });
        }
        return reply.send({
          ok: true,
          requestId,
          amount,
          fromCurrency: from,
          toCurrency: to,
          convertedAmount: Math.round(amount * verified.rate * 100) / 100,
          rate: verified.rate,
          source: verified.source,
          isStale: verified.isStale,
          rateTimestamp: verified.rateTimestamp,
          expiresAt: verified.expiresAt,
          isDisplayOnly: true,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'Currency conversion failed');
        return reply.status(503).send({
          ok: false,
          requestId,
          error: {
            code: 'EXCHANGE_RATE_UNAVAILABLE',
            message: 'No verified exchange rate is available for this currency pair.',
            status: 503,
          },
        });
      }
    }
  );

  // --- Historical rates remain explicitly mock-only (not used for display) ---
  fastify.get(
    '/historical',
    async (request, reply) => {
      const { fromCurrency = 'USD', toCurrency, date } = request.query as {
        fromCurrency?: string;
        toCurrency: string;
        date: string;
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
      const rate = await exchangeRateService.getHistoricalRate(
        fromCurrency.toUpperCase(),
        toCurrency.toUpperCase(),
        date,
      );
      return reply.send({
        ok: true,
        fromCurrency: fromCurrency.toUpperCase(),
        toCurrency: toCurrency.toUpperCase(),
        date,
        rate,
        source: 'mock',
        isDisplayOnly: true,
      });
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

      const user = await authenticateUser(authHeader.substring(7));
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
        return reply.send({ ok: true, requestId, fetched: result.fetched, failed: result.failed });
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

  // --- Best available verified rate for a currency pair ---
  fastify.get(
    '/rates/:baseCurrency/:targetCurrency',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { baseCurrency, targetCurrency } = request.params as {
        baseCurrency: string;
        targetCurrency: string;
      };
      try {
        const verified = await getVerifiedRate(
          getSupabaseAdmin(),
          baseCurrency,
          targetCurrency,
          { allowLiveFetch: true },
        );
        if (!verified) {
          return reply.status(404).send({
            ok: false,
            requestId,
            error: { code: 'RATE_NOT_FOUND', message: 'No verified exchange rate available for this currency pair.', status: 404 },
          });
        }
        return reply.send({ ok: true, requestId, ...verified, isDisplayOnly: true });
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
