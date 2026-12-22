import fastify, { LogController, type FastifyBaseLogger } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimitPlugin from './middleware/rate-limit.ts';
import requestIdPlugin from './middleware/request-id.ts';
import installErrorHandler from './middleware/error-handler.ts';
import authPlugin from './modules/auth/auth.routes.ts';
import devicesPlugin from './modules/devices/devices.routes.ts';
import entitlementsPlugin from './modules/entitlements/entitlements.routes.ts';
import plansPlugin from './modules/plans/plans.routes.ts';
import subscriptionsPlugin from './modules/subscriptions/subscriptions.routes.ts';
import usageMeteringPlugin from './modules/subscriptions/usage-metering.routes.ts';
import paymentsPlugin from './modules/payments/payments.routes.ts';
import creditsPlugin from './modules/credits/credits.routes.ts';
import usagePlugin from './modules/usage/usage.routes.ts';
import aiGatewayPlugin from './modules/ai-gateway/ai-gateway.routes.ts';
import modulesPlugin from './modules/modules/module-catalogue.routes.ts';
import downloadsPlugin from './modules/downloads/download-authorization.routes.ts';
import releasesPlugin from './modules/releases/releases.routes.ts';
import pricingPlugin from './modules/pricing/pricing.routes.ts';
import exchangeRatePlugin from './modules/pricing/exchange-rate.routes.ts';
import pricingEnginePlugin from './modules/pricing/pricing-engine.routes.ts';
import backupsPlugin from './modules/backups/backup.routes.ts';
import notificationsPlugin from './modules/notifications/notification.routes.ts';
import adminPlugin from './modules/admin/admin.routes.ts';
import accountPlugin from './modules/account/account.routes.ts';
import aiModesPlugin from './modules/account/ai-modes.routes.ts';
import providersPlugin from './modules/providers/providers.routes.ts';
import documentsPlugin from './modules/documents/documents.routes.ts';
import securityPlugin from './middleware/security.middleware.ts';
import healthPlugin from './routes/health.ts';
import { getLogger } from './lib/logger.ts';
import { buildServerConfig } from './config/server.ts';
import { getEnv } from './config/env.ts';
import { configureRateLimits } from './lib/rateLimiter.ts';

export async function buildApp() {
  const config = buildServerConfig();
  const logger = getLogger();
  const env = getEnv();

  configureRateLimits({
    trustProxy: env.TRUST_PROXY === 'true',
    isProduction: config.isProduction,
  });

  const app = fastify({
    // Bind the shared pino instance so request.log calls in route catch blocks
    // and the centralized error handler are actually emitted. With logger:false
    // request.log is a no-op, which hid production failures from Render logs.
    loggerInstance: logger as unknown as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: env.API_BODY_LIMIT_BYTES,
    requestTimeout: env.REQUEST_TIMEOUT_MS,
  });

  // Preserve exact JSON bytes for provider signature verification. The default
  // parser consumes the stream and re-stringifying the parsed object changes
  // Paystack's HMAC input.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const rawBody = typeof body === 'string' ? body : body.toString('utf8');
    (request as typeof request & { rawBody?: string }).rawBody = rawBody;
    // Endpoints such as logout take no body. An empty JSON payload is valid
    // for them; routes that require fields still reject undefined via Zod.
    if (rawBody.trim() === '') {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(rawBody));
    } catch {
      const parseError = Object.assign(new SyntaxError('Request body is not valid JSON.'), {
        statusCode: 400,
        code: 'INVALID_JSON',
      });
      done(parseError);
    }
  });

  // Security headers
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  });

  // CORS restricted to allowed origins
  await app.register(cors, {
    origin: config.allowedOrigins.length > 0 ? config.allowedOrigins : false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization', config.requestIdHeader],
    credentials: false,
    maxAge: 600,
  });

  // Central per-endpoint rate limiting (configurable, proxy-aware, consistent 429s)
  rateLimitPlugin(app);

  // Request ID + correlation
  requestIdPlugin(app, { headerName: config.requestIdHeader });

  // Structured error handling (installed on the root instance so it applies
  // to every registered route).
  installErrorHandler(app, { isProduction: config.isProduction });

  // Security middleware (security headers)
  securityPlugin(app);

  // Health / version routes (unauthenticated, no secrets). Both versioned and
  // root paths are exposed so Render health checks can target /health or
  // /api/v1/health without leaking infrastructure details.
  await app.register(healthPlugin, { prefix: '/api/v1' });
  await app.register(healthPlugin);

  // Auth routes (registration, login, logout, profile, etc.)
  await app.register(authPlugin, { prefix: '/api/v1/auth' });

  // Device routes (registration, listing, authorization, revocation)
  await app.register(devicesPlugin, { prefix: '/api/v1/devices' });

  // Entitlement routes (check, list, snapshot)
  await app.register(entitlementsPlugin, { prefix: '/api/v1/entitlements' });

  // Plans routes (plan catalogue)
  await app.register(plansPlugin, { prefix: '/api/v1/plans' });

  // Subscriptions routes (subscription management)
  await app.register(subscriptionsPlugin, { prefix: '/api/v1/subscriptions' });

  // Usage metering routes (entitlement checks, usage recording)
  await app.register(usageMeteringPlugin, { prefix: '/api/v1/subscriptions' });

  // Payments routes (checkout, webhooks, reconciliation)
  await app.register(paymentsPlugin, { prefix: '/api/v1/payments' });

  // Credits routes (balance, reserve, settle, release)
  await app.register(creditsPlugin, { prefix: '/api/v1/credits' });

  // Usage routes (customer-facing usage history)
  await app.register(usagePlugin, { prefix: '/api/v1/usage' });

  // Module catalogue routes (modules, versions)
  await app.register(modulesPlugin, { prefix: '/api/v1/modules' });

  // Download authorization routes (authorize, verify, audit)
  await app.register(downloadsPlugin, { prefix: '/api/v1/downloads' });

  // Desktop release routes (check, channels, list)
  await app.register(releasesPlugin, { prefix: '/api/v1/releases' });

  // Pricing routes (country-aware pricing)
  await app.register(pricingPlugin, { prefix: '/api/v1/pricing' });

  // Exchange rate routes
  await app.register(exchangeRatePlugin, { prefix: '/api/v1/exchange' });

  // Pricing engine routes (admin pricing rules, cost calculation)
  await app.register(pricingEnginePlugin, { prefix: '/api/v1/pricing-engine' });

  // Cloud AI gateway routes (invoke, models)
  await app.register(aiGatewayPlugin, { prefix: '/api/v1/ai' });

  // Backup routes (backup metadata, consent)
  await app.register(backupsPlugin, { prefix: '/api/v1/backups' });

  // Notification routes (test email, provider status)
  await app.register(notificationsPlugin, { prefix: '/api/v1/notifications' });

  // Admin routes (user lookup, credit adjustment, device revoke, audit)
  await app.register(adminPlugin, { prefix: '/api/v1/admin' });

  // Account routes (status, deletion, export, role management)
  await app.register(accountPlugin, { prefix: '/api/v1/account' });
  await app.register(aiModesPlugin, { prefix: '/api/v1/account' });
  await app.register(providersPlugin, { prefix: '/api/v1/providers' });
  await app.register(documentsPlugin, { prefix: '/api/v1/documents' });

  // 404 handler (setNotFoundHandler avoids method conflicts with CORS)
  app.setNotFoundHandler((request, reply) => {
    const requestId = request.id ?? 'unknown';
    logger.warn({ requestId, url: request.url, method: request.method }, 'route not found');
    return reply.status(404).send({
      ok: false,
      requestId,
      error: { code: 'NOT_FOUND', message: 'Route not found', status: 404 },
    });
  });

  return app;
}
