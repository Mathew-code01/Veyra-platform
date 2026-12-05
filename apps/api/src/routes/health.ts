import type { FastifyPluginAsync } from 'fastify';
import { HealthResponseSchema, ReadinessResponseSchema, VersionResponseSchema } from '../../../../packages/contracts/src/index.ts';
import { getLogger } from '../lib/logger.ts';
import { buildServerConfig } from '../config/server.ts';
import { getEnv } from '../config/env.ts';
import { getSupabaseAdmin } from '../integrations/supabase/client.ts';

const healthPlugin: FastifyPluginAsync = async (fastify) => {
  const logger = getLogger();
  const config = buildServerConfig();
  const startTime = process.uptime() * 1000;

  const env = getEnv();

  async function databaseDependency(): Promise<{ name: 'database'; status: 'ok' | 'error'; detail: string }> {
    // Enabled in production by default; opt-in elsewhere to keep local tests
    // fast and offline-safe.
    if (!config.isProduction && env.READINESS_CHECK_DB !== 'true') {
      return { name: 'database', status: 'ok', detail: 'not checked' };
    }

    try {
      const client = getSupabaseAdmin();
      const query = client.from('profiles').select('id').limit(1);
      const timeout = new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), env.READINESS_TIMEOUT_MS);
        if (typeof timer.unref === 'function') timer.unref();
      });
      const result = await Promise.race([query, timeout]);
      if (result.error) {
        logger.error({ requestId: 'readiness' }, 'readiness database check failed');
        return { name: 'database', status: 'error', detail: 'unavailable' };
      }
      return { name: 'database', status: 'ok', detail: 'reachable' };
    } catch {
      logger.error({ requestId: 'readiness' }, 'readiness database check timed out');
      return { name: 'database', status: 'error', detail: 'unavailable' };
    }
  }

  fastify.get('/health', async (_request, reply) => {
    const requestId = _request.id ?? 'unknown';
    const dependencies = [
      { name: 'api', status: 'ok' as const, detail: 'service running' },
    ];
    const response = {
      ok: true,
      status: 'ok' as const,
      service: 'veyra-platform',
      version: '0.1.0',
      environment: config.nodeEnv,
      uptimeMs: process.uptime() * 1000 - startTime,
      dependencies,
      requestId,
    };
    const parsed = HealthResponseSchema.safeParse(response);
    if (!parsed.success) {
      return reply.status(500).send({ ok: false, requestId, error: { code: 'INTERNAL_ERROR', message: 'Health response malformed', status: 500 } });
    }
    logger.info({ requestId }, 'health check');
    return reply.send(parsed.data);
  });

  fastify.get('/ready', async (_request, reply) => {
    const requestId = _request.id ?? 'unknown';
    const database = await databaseDependency();

    if (database.status === 'error') {
      logger.error({ requestId }, 'readiness check failed');
      return reply.status(503).send({
        ok: false,
        requestId,
        error: {
          code: 'NOT_READY',
          message: 'Service is not ready.',
          status: 503,
        },
      });
    }

    const response = {
      ok: true,
      status: 'ok' as const,
      service: 'veyra-platform',
      version: '0.1.0',
      environment: config.nodeEnv,
      uptimeMs: process.uptime() * 1000 - startTime,
      dependencies: [{ name: 'api', status: 'ok' as const, detail: 'service ready' }, database],
      requestId,
    };
    const parsed = ReadinessResponseSchema.safeParse(response);
    if (!parsed.success) {
      return reply.status(500).send({ ok: false, requestId, error: { code: 'INTERNAL_ERROR', message: 'Readiness response malformed', status: 500 } });
    }
    logger.info({ requestId }, 'readiness check');
    return reply.send(parsed.data);
  });

  fastify.get('/version', async (_request, reply) => {
    const requestId = _request.id ?? 'unknown';
    const response = {
      ok: true,
      service: 'veyra-platform',
      version: '0.1.0',
      apiVersion: config.apiVersion,
      requestId,
    };
    const parsed = VersionResponseSchema.safeParse(response);
    if (!parsed.success) {
      return reply.status(500).send({ ok: false, requestId, error: { code: 'INTERNAL_ERROR', message: 'Version response malformed', status: 500 } });
    }
    return reply.send(parsed.data);
  });
};

export default healthPlugin;
