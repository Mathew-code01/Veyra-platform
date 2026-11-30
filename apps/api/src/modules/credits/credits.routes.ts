import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import {
  reserveCredits,
  settleReservation,
  releaseReservation,
  getCreditBalance,
} from './credits.service.js';
import { quoteCreditPurchaseFromDb } from '../pricing/credit-pricing.service.js';
import { getSupportedCountryCurrencies, getCurrencyConfig } from '../pricing/country-pricing.service.js';
import { createCreditCheckoutSession } from '../payments/payments.service.js';
import { authenticateUser } from '../auth/auth.service.js';

function resolveCountryForCurrency(currency: string): string | null {
  const match = getSupportedCountryCurrencies().find(
    (candidate) => candidate.currency.toUpperCase() === currency.toUpperCase(),
  );
  return match?.country ?? null;
}

const creditsPlugin: FastifyPluginAsync = async (fastify) => {
  // --- Credit purchase ---
  fastify.post('/purchase', async (request, reply) => {
    const requestId = request.id ?? 'unknown';

    let body: {
      quantity: number;
      currency: string;
      country?: string;
      successUrl: string;
      cancelUrl: string;
    };
    try {
      body = z.object({
        quantity: z.number().int().positive().max(100_000_000),
        currency: z.string().length(3).transform((value) => value.toUpperCase()),
        country: z.string().length(2).transform((value) => value.toUpperCase()).optional(),
        successUrl: z.string().url(),
        cancelUrl: z.string().url(),
      }).parse(request.body);
    } catch {
      return reply.status(400).send({
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', status: 400 },
      });
    }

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

    const country = body.country ?? resolveCountryForCurrency(body.currency);
    if (!country || !getCurrencyConfig(country, body.currency)) {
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
      const quoted = await quoteCreditPurchaseFromDb(adminClient, country, body.currency, body.quantity);
      if (!quoted.ok) {
        return reply.status(503).send({
          ok: false,
          requestId,
          error: { code: quoted.code, message: quoted.message, status: 503 },
        });
      }

      const checkout = await createCreditCheckoutSession(
        adminClient,
        user.id,
        user.email,
        quoted.quote,
        body.successUrl,
        body.cancelUrl,
      );

      return reply.send({
        ok: true,
        requestId,
        checkoutUrl: checkout.checkoutUrl,
        checkoutSessionId: checkout.sessionId,
        quote: checkout.quote,
      });
    } catch (err) {
      request.log.error({ requestId, err }, 'credit purchase checkout error');
      return reply.status(503).send({
        ok: false,
        requestId,
        error: {
          code: 'CREDIT_PURCHASE_UNAVAILABLE',
          message: 'Credit checkout is not available right now. No charge was made.',
          status: 503,
        },
      });
    }
  });

  // --- Credit ledger history ---
  fastify.get('/history', async (request, reply) => {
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
    try {
      const userClient = getSupabaseAdmin();
      const { data, error } = await userClient
        .from('credit_ledger_transactions')
        .select('id, type, amount_cents, balance_after_cents, idempotency_key, reference_type, reference_id, description, created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      return reply.send({
        ok: true,
        requestId,
        transactions: (data ?? []).map((transaction) => ({
          id: transaction.id,
          type: transaction.type,
          amountCents: transaction.amount_cents,
          balanceAfterCents: transaction.balance_after_cents,
          referenceType: transaction.reference_type ?? undefined,
          referenceId: transaction.reference_id ?? undefined,
          description: transaction.description ?? undefined,
          createdAt: transaction.created_at,
        })),
      });
    } catch (error) {
      request.log.error({ requestId, error }, 'Credit history read failed');
      return reply.status(500).send({
        ok: false,
        requestId,
        error: { code: 'CREDIT_HISTORY_ERROR', message: 'Unable to load credit history.', status: 500 },
      });
    }
  });
  // --- Get credit balance ---
  fastify.get(
    '/balance',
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

      try {
        const adminClient = getSupabaseAdmin();
        const result = await getCreditBalance(adminClient, user.id);

        return reply.send({
          ok: true,
          requestId,
          balance: result ?? { balanceCents: 0, currency: 'USD' },
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'credit balance error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'CREDIT_ERROR',
            message: 'An unexpected error occurred while fetching credit balance.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Reserve credits ---
  fastify.post(
    '/reserve',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: { amountCents: number; idempotencyKey: string; service?: string; referenceId?: string };
      try {
        body = z.object({
          amountCents: z.number().int().positive(),
          idempotencyKey: z.string().min(1),
          service: z.string().optional(),
          referenceId: z.string().optional(),
        }).parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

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

      try {
        const adminClient = getSupabaseAdmin();
        const result = await reserveCredits(adminClient, user.id, body.amountCents, {
          idempotencyKey: body.idempotencyKey,
          referenceType: body.service ?? undefined,
          referenceId: body.referenceId ?? undefined,
          expiresInSeconds: 300,
          description: `Credit reserved for ${body.service ?? 'usage'}`,
        });

        if (!result.ok) {
          return reply.status(400).send({
            ok: false,
            requestId,
            error: {
              code: 'RESERVATION_FAILED',
              message: result.error ?? 'Reservation failed.',
              status: 400,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          reservationId: result.reservationId,
          balanceCents: result.balanceCents,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'credit reserve error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'RESERVATION_ERROR',
            message: 'An unexpected error occurred while reserving credits.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Settle a reservation ---
  fastify.post(
    '/settle',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: { reservationId: string };
      try {
        body = z.object({ reservationId: z.string().uuid() }).parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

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

      try {
        const adminClient = getSupabaseAdmin();
        const result = await settleReservation(adminClient, body.reservationId, user.id);

        if (!result.ok) {
          return reply.status(400).send({
            ok: false,
            requestId,
            error: {
              code: 'SETTLEMENT_FAILED',
              message: result.error ?? 'Settlement failed.',
              status: 400,
            },
          });
        }

        return reply.send({ ok: true, requestId });
      } catch (err) {
        request.log.error({ requestId, err }, 'credit settle error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'SETTLEMENT_ERROR',
            message: 'An unexpected error occurred while settling reservation.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Release a reservation ---
  fastify.post(
    '/release',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: { reservationId: string };
      try {
        body = z.object({ reservationId: z.string().uuid() }).parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            status: 400,
          },
        });
      }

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

      try {
        const adminClient = getSupabaseAdmin();
        const result = await releaseReservation(adminClient, body.reservationId, user.id);

        if (!result.ok) {
          return reply.status(400).send({
            ok: false,
            requestId,
            error: {
              code: 'RELEASE_FAILED',
              message: result.error ?? 'Release failed.',
              status: 400,
            },
          });
        }

        return reply.send({ ok: true, requestId });
      } catch (err) {
        request.log.error({ requestId, err }, 'credit release error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'RELEASE_ERROR',
            message: 'An unexpected error occurred while releasing reservation.',
            status: 500,
          },
        });
      }
    }
  );
};

export default creditsPlugin;
