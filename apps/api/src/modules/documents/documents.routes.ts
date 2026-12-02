import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import { authenticateUser } from '../auth/auth.service.js';

const sha256Schema = z.string().length(64).regex(/^[a-f0-9]+$/);

const documentsPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.post('/upload', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 } });
    }
    const user = await authenticateUser(authHeader.substring(7));
    if (!user) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 } });
    }
    return reply.status(501).send({
      ok: false,
      requestId,
      error: {
        code: 'DOCUMENT_STORAGE_NOT_CONFIGURED',
        message: 'Private document storage is not configured. The Desktop document pipeline remains local-only until storage is approved.',
        status: 501,
      },
    });
  });

  fastify.get('', async (request, reply) => {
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
      .from('document_metadata')
      .select('id, filename, mime_type, byte_size, sha256, storage_status, storage_provider, created_at, updated_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) {
      request.log.error({ requestId, error }, 'Document metadata list failed');
      return reply.status(500).send({ ok: false, requestId, error: { code: 'DOCUMENT_LIST_ERROR', message: 'Unable to list document metadata.', status: 500 } });
    }
    return reply.send({
      ok: true,
      requestId,
      documents: (data ?? []).map((item) => ({
        id: item.id,
        filename: item.filename,
        mimeType: item.mime_type,
        byteSize: item.byte_size,
        sha256: item.sha256,
        storageStatus: item.storage_status,
        storageProvider: item.storage_provider,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
      })),
    });
  });

  fastify.get('/:documentId', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    const { documentId } = request.params as { documentId: string };
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 } });
    }
    const user = await authenticateUser(authHeader.substring(7));
    if (!user) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 } });
    }
    const { data, error } = await getSupabaseAdmin()
      .from('document_metadata')
      .select('*')
      .eq('id', documentId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (error) {
      request.log.error({ requestId, error }, 'Document metadata read failed');
      return reply.status(500).send({ ok: false, requestId, error: { code: 'DOCUMENT_READ_ERROR', message: 'Unable to read document metadata.', status: 500 } });
    }
    if (!data) {
      return reply.status(404).send({ ok: false, requestId, error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document not found.', status: 404 } });
    }
    return reply.send({
      ok: true,
      requestId,
      document: {
        id: data.id,
        filename: data.filename,
        mimeType: data.mime_type,
        byteSize: data.byte_size,
        sha256: data.sha256,
        storageStatus: data.storage_status,
        storageProvider: data.storage_provider,
        createdAt: data.created_at,
        updatedAt: data.updated_at,
      },
    });
  });

  fastify.post('/:documentId/analyze', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    return reply.status(501).send({
      ok: false,
      requestId,
      error: {
        code: 'DOCUMENT_ANALYSIS_NOT_CONFIGURED',
        message: 'Remote document analysis requires approved private storage and provider consent.',
        status: 501,
      },
    });
  });

  fastify.delete('/:documentId', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    const { documentId } = request.params as { documentId: string };
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 } });
    }
    const user = await authenticateUser(authHeader.substring(7));
    if (!user) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 } });
    }
    const { error } = await getSupabaseAdmin()
      .from('document_metadata')
      .delete()
      .eq('id', documentId)
      .eq('user_id', user.id);
    if (error) {
      request.log.error({ requestId, error }, 'Document metadata delete failed');
      return reply.status(500).send({ ok: false, requestId, error: { code: 'DOCUMENT_DELETE_ERROR', message: 'Unable to delete document metadata.', status: 500 } });
    }
    return reply.send({ ok: true, requestId, documentId, deleted: true });
  });

  void sha256Schema;
};

export default documentsPlugin;
