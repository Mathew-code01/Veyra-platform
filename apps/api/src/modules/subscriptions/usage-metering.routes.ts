import type { FastifyPluginAsync } from 'fastify';
import { getSupabaseAdmin, getSupabaseUser } from '../../integrations/supabase/client.js';
import { authenticateUser } from '../auth/auth.service.js';
import {
  checkUsageEntitlement,
  recordCloudUsage,
  getUsageState,
} from './usage-metering.service.js';

const usageMeteringPlugin: FastifyPluginAsync = async (fastify) => {
  // --- Check if a user can start a cloud AI session under their plan ---
  fastify.get(
    '/usage/entitlement',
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

      const { modelId } = request.query as { modelId?: string };

      try {
        const userClient = getSupabaseUser(accessToken);
        const result = await checkUsageEntitlement(userClient, user.id, modelId);
        return reply.send({ ok: true, requestId, entitlement: result });
      } catch (err) {
        request.log.error({ requestId, err }, 'usage entitlement check error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'USAGE_ENTITLEMENT_ERROR', message: 'Unable to check usage entitlement.', status: 500 },
        });
      }
    }
  );

  // --- Record cloud AI usage against a subscription allowance ---
  fastify.post(
    '/usage/record',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: {
        subscriptionId: string;
        sessionSeconds: number;
        modelId?: string;
        modelMultiplierBps?: number;
        service: string;
      };
      try {
        body = z.object({
          subscriptionId: z.string().uuid(),
          sessionSeconds: z.number().int().positive(),
          modelId: z.string().optional(),
          modelMultiplierBps: z.number().int().min(1).max(1_000_000).optional(),
          service: z.string().min(1),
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
        const result = await recordCloudUsage(adminClient, {
          userId: user.id,
          subscriptionId: body.subscriptionId,
          sessionSeconds: body.sessionSeconds,
          modelId: body.modelId,
          modelMultiplierBps: body.modelMultiplierBps,
          service: body.service,
        });
        return reply.send({ requestId, ...result });
      } catch (err) {
        request.log.error({ requestId, err }, 'usage record error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'USAGE_RECORD_ERROR', message: 'Unable to record cloud usage.', status: 500 },
        });
      }
    }
  );

  // --- Get current usage state for the user's active subscription ---
  fastify.get(
    '/usage/state',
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

      try {
        const userClient = getSupabaseUser(accessToken);
        const result = await getUsageState(userClient, user.id);
        return reply.send({ ok: true, requestId, usage: result });
      } catch (err) {
        request.log.error({ requestId, err }, 'usage state error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'USAGE_STATE_ERROR', message: 'Unable to get usage state.', status: 500 },
        });
      }
    }
  );
};

import { z } from 'zod';

export default usageMeteringPlugin;
