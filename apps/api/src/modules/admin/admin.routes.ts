import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import {
  adminLookupUser,
  adminAdjustCredits,
  adminRevokeDevice,
  listAdminAuditEventsPaginated,
  adminListUsers,
  adminGetSubscription,
  adminListPaymentTransactions,
  adminStats,
} from './admin.service.js';
import {
  createPriceBook,
  publishPriceBook,
  archivePriceBook,
  updatePriceBook,
  updatePlanAllowance,
  updatePlanPrice,
  listPriceBooks,
  listPricingAudit,
  storeExchangeRate,
  getStoredExchangeRate,
  previewPriceBook,
} from './price-book.service.js';
import { authenticateUser } from '../auth/auth.service.js';
import { hasAdminRole, assignRole } from '../account/account.service.js';
import { PricingConfigurationError } from '../pricing/pricing-catalogue.js';

const adminPlugin: FastifyPluginAsync = async (fastify) => {
  // Admin: configure the internal monthly managed Cloud AI provider-cost cap.
  // The value is not a customer credit balance or a public usage promise.
  fastify.put('/plans/:planId/cloud-cost-limit', async (request, reply) => {
    const requestId = request.id ?? 'unknown';
    const params = z.object({ planId: z.string().uuid() }).safeParse(request.params);
    const body = z.object({ monthlyLimitCents: z.number().int().min(1).max(1_000_000).nullable() }).safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.status(400).send({ ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Provide a valid Cloud plan ID and a positive monthly cost limit in USD cents, or null to disable Cloud AI for the plan.', status: 400 } });
    }

    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header.', status: 401 } });
    }
    const user = await authenticateUser(authHeader.substring(7));
    if (!user) return reply.status(401).send({ ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.', status: 401 } });

    const adminClient = getSupabaseAdmin();
    if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
      return reply.status(403).send({ ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 } });
    }

    const { data: plan, error } = await adminClient.from('plans')
      .update({ cloud_ai_monthly_cost_limit_cents: body.data.monthlyLimitCents })
      .eq('id', params.data.planId)
      .eq('family', 'cloud')
      .eq('is_dev_fixture', false)
      .select('id, cloud_ai_monthly_cost_limit_cents')
      .maybeSingle();
    if (error || !plan) {
      request.log.error({ requestId, error }, 'Cloud AI cost limit update failed');
      return reply.status(error ? 500 : 404).send({ ok: false, requestId, error: { code: error ? 'PLAN_UPDATE_ERROR' : 'PLAN_NOT_FOUND', message: error ? 'Unable to update the Cloud plan cost limit.' : 'Commercial Cloud plan not found.', status: error ? 500 : 404 } });
    }

    await adminClient.from('admin_audit_events').insert({
      admin_user_id: user.id,
      action: 'cloud_ai_cost_limit_updated',
      target_type: 'plan',
      target_id: plan.id,
      metadata: { monthlyLimitCents: plan.cloud_ai_monthly_cost_limit_cents },
    });
    return reply.send({ ok: true, requestId, planId: plan.id, monthlyLimitCents: plan.cloud_ai_monthly_cost_limit_cents });
  });

  // --- Admin: User lookup ---
  fastify.get(
    '/users/:userId',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { userId } = request.params as { userId: string };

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
        const result = await adminLookupUser(adminClient, user.id, userId, 'admin');

        if (!result.ok) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: result.error,
              message: 'Admin access required.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          user: result.user,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin user lookup error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'ADMIN_LOOKUP_ERROR',
            message: 'An unexpected error occurred during user lookup.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Admin: Credit adjustment ---
  fastify.post(
    '/credits/adjust',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: { userId: string; amountCents: number; reason: string; idempotencyKey: string };
      try {
        body = z.object({
          userId: z.string().uuid(),
          amountCents: z.number().int(),
          reason: z.string().min(1),
          idempotencyKey: z.string().min(1),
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
        const result = await adminAdjustCredits(
          adminClient,
          user.id,
          body.userId,
          body.amountCents,
          body.reason,
          body.idempotencyKey,
          'billing',
        );

        if (!result.ok) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: result.error,
              message: 'Admin access required.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          userId: result.userId,
          amountCents: result.amountCents,
          newBalance: result.newBalance,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin credit adjustment error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'ADMIN_CREDIT_ERROR',
            message: 'An unexpected error occurred during credit adjustment.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Admin: Device revoke ---
  fastify.post(
    '/devices/revoke',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: { deviceId: string; userId: string; reason: string };
      try {
        body = z.object({
          deviceId: z.string().uuid(),
          userId: z.string().uuid(),
          reason: z.string().min(1),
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
        const result = await adminRevokeDevice(
          adminClient,
          user.id,
          body.deviceId,
          body.userId,
          body.reason,
          'admin',
        );

        if (!result.ok) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: result.error,
              message: 'Admin access required.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          deviceId: result.deviceId,
          userId: result.userId,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin device revoke error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'ADMIN_DEVICE_ERROR',
            message: 'An unexpected error occurred during device revocation.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Admin: Audit events ---
  fastify.get(
    '/audit',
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
        const result = await listAdminAuditEventsPaginated(adminClient, user.id, 'auditor');

        if (!result.ok) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: result.error,
              message: 'Admin access required.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          auditEvents: result.auditEvents,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin audit error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'ADMIN_AUDIT_ERROR',
            message: 'An unexpected error occurred while listing audit events.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Admin: List all users ---
  fastify.get(
    '/users',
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
        const page = (request.query as { page?: string }).page ? parseInt(String((request.query as { page?: string }).page), 10) : 1;
        const pageSize = (request.query as { pageSize?: string }).pageSize ? parseInt(String((request.query as { pageSize?: string }).pageSize), 10) : 50;
        const result = await adminListUsers(adminClient, user.id, 'admin', page, pageSize);

        if (!result.ok) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: result.error,
              message: 'Admin access required.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          users: result.users,
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin user list error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'ADMIN_USER_LIST_ERROR',
            message: 'An unexpected error occurred while listing users.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Admin: Get user subscription ---
  fastify.get(
    '/users/:userId/subscription',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { userId } = request.params as { userId: string };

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
        const result = await adminGetSubscription(adminClient, user.id, userId, 'admin');

        if (!result.ok) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: result.error,
              message: 'Admin access required.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          subscription: result.subscription,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin subscription lookup error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'ADMIN_SUBSCRIPTION_ERROR',
            message: 'An unexpected error occurred while looking up subscription.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Admin: List payment transactions ---
  fastify.get(
    '/payments',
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
        const page = (request.query as { page?: string }).page ? parseInt(String((request.query as { page?: string }).page), 10) : 1;
        const pageSize = (request.query as { pageSize?: string }).pageSize ? parseInt(String((request.query as { pageSize?: string }).pageSize), 10) : 50;
        const result = await adminListPaymentTransactions(adminClient, user.id, 'billing', page, pageSize);

        if (!result.ok) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: result.error,
              message: 'Admin access required.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          transactions: result.transactions,
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin payment list error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'ADMIN_PAYMENT_LIST_ERROR',
            message: 'An unexpected error occurred while listing payments.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Admin: Platform statistics ---
  fastify.get(
    '/stats',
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
        const result = await adminStats(adminClient, user.id, 'admin');

        if (!result.ok) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: {
              code: result.error,
              message: 'Admin access required.',
              status: 403,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          stats: result.stats,
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin stats error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'ADMIN_STATS_ERROR',
            message: 'An unexpected error occurred while fetching admin stats.',
            status: 500,
          },
        });
      }
    }
  );

  // --- Admin: Role bootstrap (first admin creation) ---
  fastify.post(
    '/roles/bootstrap',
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

      const adminClient = getSupabaseAdmin();

      // Check if any admin roles exist
      const { data: existingAdmins, error: adminError } = await adminClient
        .from('admin_roles')
        .select('id')
        .eq('role', 'admin')
        .eq('is_active', true);

      if (adminError) {
        request.log.error({ requestId, err: adminError }, 'admin bootstrap check error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'BOOTSTRAP_ERROR',
            message: 'Failed to check existing admin roles.',
            status: 500,
          },
        });
      }

      if (existingAdmins && existingAdmins.length > 0) {
        return reply.status(409).send({
          ok: false,
          requestId,
          error: {
            code: 'BOOTSTRAP_ALREADY_COMPLETE',
            message: 'Admin bootstrap has already been completed.',
            status: 409,
          },
        });
      }

      // Check if the requesting user is the first user (allow self-bootstrap)
      const { count: userCount } = await adminClient
        .from('profiles')
        .select('id', { count: 'exact', head: true });

      // Allow bootstrap if this is the first user or if we're in development
      const isFirstUser = (userCount ?? 0) <= 1;
      const isDevelopment = process.env.NODE_ENV === 'development';

      if (!isFirstUser && !isDevelopment) {
        return reply.status(403).send({
          ok: false,
          requestId,
          error: {
            code: 'BOOTSTRAP_NOT_ALLOWED',
            message: 'Admin bootstrap is only allowed for the first user or in development mode.',
            status: 403,
          },
        });
      }

      // Assign admin role to the requesting user
      try {
        const result = await assignRole(
          adminClient,
          user.id, // granting admin (self)
          user.id, // target user (self)
          'admin',
        );

        if (!result.granted) {
          return reply.status(409).send({
            ok: false,
            requestId,
            error: {
              code: 'ROLE_ALREADY_EXISTS',
              message: 'Admin role already assigned to this user.',
              status: 409,
            },
          });
        }

        return reply.send({
          ok: true,
          requestId,
          message: 'Admin role bootstrapped successfully.',
          userId: user.id,
          role: 'admin',
        });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin bootstrap error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: {
            code: 'BOOTSTRAP_ERROR',
            message: 'An unexpected error occurred during admin bootstrap.',
            status: 500,
          },
        });
      }
    }
  );

  // ========================================================================
  // Admin: Price book management
  // ========================================================================

  // List all price books (includes drafts)
  fastify.get(
    '/pricing/price-books',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
          });
        }

        const result = await listPriceBooks(adminClient);
        return reply.send({ ok: true, requestId, priceBooks: result.priceBooks });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin price book list error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_PRICE_BOOK_ERROR', message: 'Unable to list price books.', status: 500 },
        });
      }
    }
  );

  // Create a price book (draft by default)
  fastify.post(
    '/pricing/price-books',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: {
        region: string;
        currency: string;
        name: string;
        baseUnitPriceCents: number;
        minQuantity: number;
        maxQuantity: number;
        quantityStep: number;
        tiers: Array<{ minQuantity: number; maxQuantity: number | null; unitDiscountBps: number; label?: string }>;
        presets: Array<{ quantity: number; label?: string; isFeatured?: boolean; sortOrder?: number }>;
        effectiveAt?: string;
        expiresAt?: string;
      };
      try {
        body = z.object({
          region: z.string().length(2),
          currency: z.string().length(3),
          name: z.string().min(1),
          baseUnitPriceCents: z.number().int().positive(),
          minQuantity: z.number().int().positive(),
          maxQuantity: z.number().int().positive(),
          quantityStep: z.number().int().positive(),
          tiers: z.array(z.object({
            minQuantity: z.number().int().positive(),
            maxQuantity: z.number().int().positive().nullable(),
            unitDiscountBps: z.number().int().min(0).max(9999),
            label: z.string().optional(),
          })),
          presets: z.array(z.object({
            quantity: z.number().int().positive(),
            label: z.string().optional(),
            isFeatured: z.boolean().optional(),
            sortOrder: z.number().optional(),
          })),
          effectiveAt: z.string().datetime().optional(),
          expiresAt: z.string().datetime().optional(),
        }).parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', status: 400 },
        });
      }

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
          });
        }

        const result = await createPriceBook(adminClient, user.id, body);
        return reply.send({ ok: true, requestId, ...result });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin price book create error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_PRICE_BOOK_ERROR', message: 'Unable to create price book.', status: 500 },
        });
      }
    }
  );

  // Publish a price book
  fastify.post(
    '/pricing/price-books/:priceBookId/publish',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { priceBookId } = request.params as { priceBookId: string };

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
          });
        }

        const result = await publishPriceBook(adminClient, user.id, priceBookId);
        return reply.send({ ok: true, requestId, ...result });
      } catch (err) {
        if (err instanceof PricingConfigurationError) {
          return reply.status(400).send({
            ok: false,
            requestId,
            error: { code: err.code, message: err.message, status: 400 },
          });
        }
        request.log.error({ requestId, err }, 'admin price book publish error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_PRICE_BOOK_ERROR', message: 'Unable to publish price book.', status: 500 },
        });
      }
    }
  );

  // Preview what a customer in a selected market would see (draft-safe).
  fastify.post(
    '/pricing/price-books/:priceBookId/preview',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { priceBookId } = request.params as { priceBookId: string };
      const body = z.object({
        country: z.string().length(2).transform((value) => value.toUpperCase()),
        currency: z.string().length(3).transform((value) => value.toUpperCase()),
      }).safeParse(request.body);
      if (!body.success) {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: { code: 'VALIDATION_ERROR', message: 'country and currency are required.', status: 400 },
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
      const adminClient = getSupabaseAdmin();
      if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
        return reply.status(403).send({
          ok: false,
          requestId,
          error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
        });
      }

      try {
        const preview = await previewPriceBook(adminClient, priceBookId, body.data.country, body.data.currency);
        return reply.send({ ok: true, requestId, ...preview });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin price book preview error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'PRICE_BOOK_PREVIEW_ERROR', message: 'Unable to preview this price book.', status: 500 },
        });
      }
    }
  );

  // Archive a price book
  fastify.post(
    '/pricing/price-books/:priceBookId/archive',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { priceBookId } = request.params as { priceBookId: string };

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
          });
        }

        const result = await archivePriceBook(adminClient, user.id, priceBookId);
        return reply.send({ ok: true, requestId, ...result });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin price book archive error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_PRICE_BOOK_ERROR', message: 'Unable to archive price book.', status: 500 },
        });
      }
    }
  );

  // Update a price book
  fastify.patch(
    '/pricing/price-books/:priceBookId',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { priceBookId } = request.params as { priceBookId: string };

      let body: { name?: string; isActive?: boolean; baseUnitPriceCents?: number; minQuantity?: number; maxQuantity?: number; quantityStep?: number; effectiveAt?: string | null; expiresAt?: string | null };
      try {
        body = z.object({
          name: z.string().min(1).optional(),
          isActive: z.boolean().optional(),
          baseUnitPriceCents: z.number().int().positive().optional(),
          minQuantity: z.number().int().positive().optional(),
          maxQuantity: z.number().int().positive().optional(),
          quantityStep: z.number().int().positive().optional(),
          effectiveAt: z.string().datetime().nullable().optional(),
          expiresAt: z.string().datetime().nullable().optional(),
        }).parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', status: 400 },
        });
      }

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
          });
        }

        const result = await updatePriceBook(adminClient, user.id, priceBookId, body);
        return reply.send({ ok: true, requestId, ...result });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin price book update error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_PRICE_BOOK_ERROR', message: 'Unable to update price book.', status: 500 },
        });
      }
    }
  );

  // Update plan price
  fastify.post(
    '/pricing/plans/:planId/price',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { planId } = request.params as { planId: string };

      let body: {
        billingInterval: 'weekly' | 'monthly' | 'yearly';
        priceCents: number;
        currency: string;
        providerPriceId?: string | null;
        isActive?: boolean;
        region?: string;
      };
      try {
        body = z.object({
          billingInterval: z.enum(['weekly', 'monthly', 'yearly']),
          priceCents: z.number().int().positive(),
          currency: z.string().length(3),
          providerPriceId: z.string().nullable().optional(),
          isActive: z.boolean().optional(),
          region: z.string().length(2).optional(),
        }).parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', status: 400 },
        });
      }

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
          });
        }

        const result = await updatePlanPrice(adminClient, user.id, { planId, ...body });
        return reply.send({ ok: true, requestId, ...result });
      } catch (err) {
        if (err instanceof PricingConfigurationError) {
          return reply.status(400).send({
            ok: false,
            requestId,
            error: { code: err.code, message: err.message, status: 400 },
          });
        }
        request.log.error({ requestId, err }, 'admin plan price update error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_PLAN_PRICE_ERROR', message: 'Unable to update plan price.', status: 500 },
        });
      }
    }
  );

  // Update plan allowance
  fastify.post(
    '/pricing/plans/:planId/allowance',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { planId } = request.params as { planId: string };

      let body: {
        maxSessionSeconds?: number | null;
        includedUsageSeconds?: number | null;
        modelUsageMultipliers?: Record<string, number> | null;
        creditsPurchasable?: boolean;
        regionRestricted?: boolean;
        availableRegions?: string[] | null;
      };
      try {
        body = z.object({
          maxSessionSeconds: z.number().int().positive().nullable().optional(),
          includedUsageSeconds: z.number().int().positive().nullable().optional(),
          modelUsageMultipliers: z.record(z.string(), z.number().int().positive()).nullable().optional(),
          creditsPurchasable: z.boolean().optional(),
          regionRestricted: z.boolean().optional(),
          availableRegions: z.array(z.string().length(2)).nullable().optional(),
        }).parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', status: 400 },
        });
      }

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
          });
        }

        const result = await updatePlanAllowance(adminClient, user.id, { planId, ...body });
        return reply.send({ ok: true, requestId, ...result });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin plan allowance update error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_PLAN_ALLOWANCE_ERROR', message: 'Unable to update plan allowance.', status: 500 },
        });
      }
    }
  );

  // List pricing audit trail
  fastify.get(
    '/pricing/audit',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin')) && !(await hasAdminRole(adminClient, user.id, 'auditor'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Admin access is required.', status: 403 },
          });
        }

        const limit = (request.query as { limit?: string }).limit ? parseInt(String((request.query as { limit?: string }).limit), 10) : 50;
        const offset = (request.query as { offset?: string }).offset ? parseInt(String((request.query as { offset?: string }).offset), 10) : 0;
        const result = await listPricingAudit(adminClient, { limit, offset });
        return reply.send({ ok: true, requestId, auditEvents: result.auditEvents, count: result.count });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin pricing audit error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_PRICING_AUDIT_ERROR', message: 'Unable to list pricing audit events.', status: 500 },
        });
      }
    }
  );

  // Store exchange rate (admin)
  fastify.post(
    '/pricing/exchange-rates',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';

      let body: { baseCurrency: string; targetCurrency: string; rate: number; source: string; expiresInHours?: number };
      try {
        body = z.object({
          baseCurrency: z.string().length(3),
          targetCurrency: z.string().length(3),
          rate: z.number().positive(),
          source: z.string().min(1),
          expiresInHours: z.number().int().positive().optional(),
        }).parse(request.body);
      } catch {
        return reply.status(400).send({
          ok: false,
          requestId,
          error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', status: 400 },
        });
      }

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        if (!(await hasAdminRole(adminClient, user.id, 'billing')) && !(await hasAdminRole(adminClient, user.id, 'admin'))) {
          return reply.status(403).send({
            ok: false,
            requestId,
            error: { code: 'FORBIDDEN', message: 'Billing administrator access is required.', status: 403 },
          });
        }

        const result = await storeExchangeRate(
          adminClient,
          user.id,
          body.baseCurrency,
          body.targetCurrency,
          body.rate,
          body.source,
          body.expiresInHours,
        );
        return reply.send({ ok: true, requestId, ...result });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin exchange rate store error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_EXCHANGE_RATE_ERROR', message: 'Unable to store exchange rate.', status: 500 },
        });
      }
    }
  );

  // Get stored exchange rate
  fastify.get(
    '/pricing/exchange-rates/:baseCurrency/:targetCurrency',
    async (request, reply) => {
      const requestId = request.id ?? 'unknown';
      const { baseCurrency, targetCurrency } = request.params as { baseCurrency: string; targetCurrency: string };

      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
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
        const result = await getStoredExchangeRate(adminClient, baseCurrency, targetCurrency);
        return reply.send({ ok: true, requestId, rate: result });
      } catch (err) {
        request.log.error({ requestId, err }, 'admin exchange rate lookup error');
        return reply.status(500).send({
          ok: false,
          requestId,
          error: { code: 'ADMIN_EXCHANGE_RATE_ERROR', message: 'Unable to look up exchange rate.', status: 500 },
        });
      }
    }
  );
};

export default adminPlugin;
