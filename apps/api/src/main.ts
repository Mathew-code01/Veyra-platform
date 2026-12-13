import dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { loadEnv, getEnv } from './config/env.ts';
import { buildServerConfig } from './config/server.ts';
import { getLogger } from './lib/logger.ts';
import { getSupabaseAdmin } from './integrations/supabase/client.ts';
import { provisionOwnerFromConfig } from './modules/admin/owner-provisioning.service.ts';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
dotenv.config({ path: resolve(projectRoot, '.env') });

async function main() {
  // 1. Validate environment before anything else. Fails fast with a clear error.
  loadEnv();

  const config = buildServerConfig();
  const logger = getLogger();

  logger.info({ service: 'veyra-platform', version: '0.1.0', env: config.nodeEnv }, 'starting server');

  const app = await buildApp();

  // Idempotent, config-driven owner provisioning. Non-fatal: a missing or
  // unverified owner must not prevent the API from serving other routes.
  const ownerEmail = getEnv().OWNER_EMAIL?.trim();
  if (ownerEmail && getEnv().NODE_ENV !== 'test') {
    try {
      const result = await provisionOwnerFromConfig(getSupabaseAdmin(), { ownerEmail });
      if (result.status === 'provisioned') {
        logger.info({ userId: result.userId }, 'owner role provisioned');
      } else if (result.status !== 'already_provisioned') {
        logger.warn(
          { status: result.status, message: result.message },
          'owner provisioning did not grant the owner role',
        );
      }
    } catch (err) {
      logger.warn({ err }, 'owner provisioning check failed (non-fatal)');
    }
  }

  try {
    const port = Number(process.env.PORT) || config.port;
    const host = config.isProduction ? '0.0.0.0' : (process.env.HOST ?? '127.0.0.1');
    await app.listen({ port, host });
    logger.info({ port, host, apiVersion: config.apiVersion }, 'server listening');

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info({ signal }, 'graceful shutdown started');
      try {
        const timeout = new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, getEnv().SHUTDOWN_TIMEOUT_MS);
          if (typeof timer.unref === 'function') timer.unref();
        });
        await Promise.race([app.close(), timeout]);
        logger.info({ signal }, 'graceful shutdown complete');
        process.exit(0);
      } catch (err) {
        logger.error({ err }, 'graceful shutdown failed');
        process.exit(1);
      }
    };

    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
  } catch (err) {
    logger.fatal({ err }, 'failed to start server');
    process.exit(1);
  }
}

// Handle unexpected errors gracefully without leaking secrets
process.on('uncaughtException', (err) => {
  getLogger().fatal({ err }, 'uncaught exception');
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  getLogger().fatal({ err: reason }, 'unhandled rejection');
  process.exit(1);
});

main().catch((err) => {
  getLogger().fatal({ err }, 'startup failed');
  process.exit(1);
});
