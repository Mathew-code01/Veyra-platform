import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // createApp() bootstraps Fastify + Supabase clients; cold starts on CI can
    // exceed Vitest's 5s default. Keep a stable ceiling for route tests.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
