import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import { authenticateUser } from '../auth/auth.service.js';
import { getAccountAiModes, updateAccountAiModes } from './ai-modes.service.js';

const aiModesPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.get('/ai-modes', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 } });
    }
    const user = await authenticateUser(authHeader.substring(7));
    if (!user) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 } });
    }
    try {
      const modes = await getAccountAiModes(getSupabaseAdmin(), user.id);
      return reply.send({ ok: true, requestId, modes });
    } catch (error) {
      request.log.error({ requestId, error }, 'AI modes read failed');
      return reply.status(500).send({ ok: false, requestId, error: { code: 'AI_MODES_ERROR', message: 'Unable to load AI modes.', status: 500 } });
    }
  });

  fastify.put('/ai-modes', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    let modes: { subscription: boolean; credits: boolean; byok: boolean; local: boolean };
    try {
      modes = z.object({
        subscription: z.boolean(),
        credits: z.boolean(),
        byok: z.boolean(),
        local: z.boolean(),
      }).parse(request.body);
    } catch {
      return reply.status(400).send({ ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', status: 400 } });
    }

    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 } });
    }
    const user = await authenticateUser(authHeader.substring(7));
    if (!user) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 } });
    }
    try {
      const result = await updateAccountAiModes(getSupabaseAdmin(), user.id, modes);
      if (!result.ok) {
        return reply.status(409).send({
          ok: false,
          requestId,
          error: {
            code: result.conflict.code,
            message: result.conflict.message,
            status: 409,
          },
        });
      }
      return reply.send({ ok: true, requestId, modes: result.modes });
    } catch (error) {
      request.log.error({ requestId, error }, 'AI modes update failed');
      return reply.status(500).send({ ok: false, requestId, error: { code: 'AI_MODES_ERROR', message: 'Unable to update AI modes.', status: 500 } });
    }
  });
};

export default aiModesPlugin;
