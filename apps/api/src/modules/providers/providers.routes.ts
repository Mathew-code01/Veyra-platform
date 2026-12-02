import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import { authenticateUser } from '../auth/auth.service.js';

const providersPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.get('/credentials', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 } });
    }
    const user = await authenticateUser(authHeader.substring(7));
    if (!user) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 } });
    }
    const { data, error } = await getSupabaseAdmin()
      .from('provider_credentials_metadata')
      .select('provider_id, status, masked_reference, last_verified_at, updated_at')
      .eq('user_id', user.id);
    if (error) {
      request.log.error({ requestId, error }, 'Provider credential metadata read failed');
      return reply.status(500).send({ ok: false, requestId, error: { code: 'PROVIDER_METADATA_ERROR', message: 'Unable to load provider metadata.', status: 500 } });
    }
    return reply.send({
      ok: true,
      requestId,
      credentials: (data ?? []).map((item) => ({
        providerId: item.provider_id,
        status: item.status,
        maskedReference: item.masked_reference ?? undefined,
        lastVerifiedAt: item.last_verified_at ?? undefined,
        updatedAt: item.updated_at,
      })),
    });
  });

  fastify.put('/credentials/:providerId', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    const { providerId } = request.params as { providerId: string };
    let body: { status: 'configured' | 'verification_failed' | 'verified'; maskedReference?: string };
    try {
      body = z.object({
        status: z.enum(['configured', 'verification_failed', 'verified']),
        maskedReference: z.string().max(128).regex(/^[*A-Za-z0-9._-]*$/).optional(),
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
    if (!/^[a-z0-9_-]{1,64}$/i.test(providerId)) {
      return reply.status(400).send({ ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Invalid provider identifier.', status: 400 } });
    }
    const { error } = await getSupabaseAdmin()
      .from('provider_credentials_metadata')
      .upsert({
        user_id: user.id,
        provider_id: providerId,
        status: body.status,
        masked_reference: body.maskedReference ?? null,
        last_verified_at: body.status === 'verified' ? new Date().toISOString() : null,
      }, { onConflict: 'user_id,provider_id' });
    if (error) {
      request.log.error({ requestId, error }, 'Provider credential metadata update failed');
      return reply.status(500).send({ ok: false, requestId, error: { code: 'PROVIDER_METADATA_ERROR', message: 'Unable to update provider metadata.', status: 500 } });
    }
    return reply.send({ ok: true, requestId, providerId, status: body.status, secretStoredRemotely: false });
  });

  fastify.delete('/credentials/:providerId', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    const { providerId } = request.params as { providerId: string };
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 } });
    }
    const user = await authenticateUser(authHeader.substring(7));
    if (!user) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 } });
    }
    const { error } = await getSupabaseAdmin()
      .from('provider_credentials_metadata')
      .delete()
      .eq('user_id', user.id)
      .eq('provider_id', providerId);
    if (error) {
      request.log.error({ requestId, error }, 'Provider credential metadata delete failed');
      return reply.status(500).send({ ok: false, requestId, error: { code: 'PROVIDER_METADATA_ERROR', message: 'Unable to delete provider metadata.', status: 500 } });
    }
    return reply.send({ ok: true, requestId, providerId, deleted: true, secretStoredRemotely: false });
  });
};

export default providersPlugin;