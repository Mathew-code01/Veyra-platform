import type { FastifyInstance } from 'fastify';
import { generateCorrelationId } from '../lib/correlation-id.ts';
import { getEnv } from '../config/env.ts';

interface RequestIdOptions {
  headerName?: string;
}

/**
 * Install request-id handling on the root instance. Registering this as an
 * encapsulated plugin would scope the onRequest hook to the plugin only.
 */
export function installRequestId(fastify: FastifyInstance, opts: RequestIdOptions = {}): void {
  const env = getEnv();
  const headerName = opts.headerName ?? env.REQUEST_ID_HEADER;
  const normalizedHeader = headerName.toLowerCase();

  fastify.addHook('onRequest', async (request, reply) => {
    const raw = request.headers[normalizedHeader];
    const incoming = typeof raw === 'string' ? raw.trim() : '';
    // Restrict client-supplied IDs: they are reflected in responses and logs.
    const requestId = /^[A-Za-z0-9._:-]{1,128}$/.test(incoming)
      ? incoming
      : generateCorrelationId();
    request.id = requestId;
    request.log = request.log.child({ requestId });
    reply.header(headerName, requestId);
  });
}

export default installRequestId;
