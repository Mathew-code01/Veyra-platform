# Veyra Platform — Environment Variables Reference

This document lists every environment variable read by the backend, its purpose, whether it is required, and how it should be configured in production.

## Variable Matrix

| Variable | Referenced In | Purpose | Required | Production Config | Secret? |
|----------|---------------|---------|----------|-------------------|---------|
| **Application** | | | | | |
| `NODE_ENV` | `apps/api/src/config/env.ts` | Runtime environment (`development`, `test`, `production`) | Yes | `production` | No |
| `PORT` | `apps/api/src/config/env.ts` | HTTP port (Render injects this automatically) | Yes | Render-managed | No |
| `API_BASE_URL` | `apps/api/src/config/env.ts` | Public base URL of the deployed API | Yes | `https://api.veyra.example.com` | No |
| `API_VERSION` | `apps/api/src/config/env.ts` | API version prefix (default: `v1`) | No | `v1` | No |
| `REQUEST_ID_HEADER` | `apps/api/src/config/env.ts` | Header name for request correlation ID | No | `X-Request-Id` | No |
| **CORS / Origins** | | | | | |
| `ALLOWED_ORIGINS` | `apps/api/src/config/env.ts`, `apps/api/src/app.ts` | Comma-separated trusted origins for CORS. `*` rejected in production. | Yes | `https://veyra.app,https://app.veyra.app` | No |
| `CHECKOUT_REDIRECT_ORIGINS` | `apps/api/src/config/env.ts`, `apps/api/src/modules/auth/password-recovery-origin.ts` | Allowlist for post-checkout browser redirects | No | Same as `ALLOWED_ORIGINS` or subset | No |
| **Logging** | | | | | |
| `LOG_LEVEL` | `apps/api/src/config/env.ts`, `apps/api/src/lib/logger.ts` | Log verbosity (`fatal`, `error`, `warn`, `info`, `debug`, `trace`) | No | `info` | No |
| **Network / Runtime** | | | | | |
| `TRUST_PROXY` | `apps/api/src/config/env.ts`, `apps/api/src/lib/rateLimiter.ts` | Trust `X-Forwarded-For`/`X-Real-IP` headers (only behind Render proxy) | No | `true` | No |
| `RATE_LIMIT_ENABLED` | `apps/api/src/config/env.ts`, `apps/api/src/lib/rateLimiter.ts` | Enable central rate limiting | No | `true` | No |
| `RATE_LIMIT_STORE` | `apps/api/src/config/env.ts`, `apps/api/src/lib/rateLimiter.ts` | Rate limit store type (only `memory` implemented) | No | `memory` | No |
| `API_BODY_LIMIT_BYTES` | `apps/api/src/config/env.ts`, `apps/api/src/app.ts` | Max request body size in bytes | No | `1048576` (1 MB) | No |
| `REQUEST_TIMEOUT_MS` | `apps/api/src/config/env.ts`, `apps/api/src/app.ts` | Request timeout in milliseconds | No | `30000` | No |
| `READINESS_TIMEOUT_MS` | `apps/api/src/config/env.ts`, `apps/api/src/routes/health.ts` | Database readiness check timeout | No | `5000` | No |
| `READINESS_CHECK_DB` | `apps/api/src/config/env.ts`, `apps/api/src/routes/health.ts` | Enable DB check in `/ready` outside production | No | `false` | No |
| `SHUTDOWN_TIMEOUT_MS` | `apps/api/src/config/env.ts`, `apps/api/src/main.ts` | Graceful shutdown timeout | No | `10000` | No |
| **Owner / Founder** | | | | | |
| `OWNER_EMAIL` | `apps/api/src/config/env.ts`, `apps/api/src/main.ts`, `apps/api/src/modules/auth/auth.routes.ts`, `apps/api/src/modules/admin/owner-provisioning.service.ts` | Exact founder email for server-side owner role provisioning. User must exist in Supabase Auth with verified email. | Yes (prod) | `founder@veyra.example.com` | No (but sensitive) |
| **Supabase** | | | | | |
| `SUPABASE_URL` | `apps/api/src/config/env.ts`, `apps/api/src/integrations/supabase/client.ts` | Supabase project URL | Yes | `https://cyoavpeazeatnlnfbbag.supabase.co` | No |
| `SUPABASE_ANON_KEY` | `apps/api/src/config/env.ts`, `apps/api/src/integrations/supabase/client.ts` | Supabase anon (publishable) key for user-scoped clients | Yes | From Supabase Dashboard → Settings → API | No (publishable) |
| `SUPABASE_SERVICE_ROLE_KEY` | `apps/api/src/config/env.ts`, `apps/api/src/integrations/supabase/client.ts` | Supabase service-role key for admin operations. **Never expose to clients.** | Yes | From Supabase Dashboard → Settings → API | **Yes** |
| `DATABASE_URL` | `apps/api/src/config/env.ts` | Optional direct PostgreSQL connection string (not used by default) | No | Optional | **Yes** |
| `SUPABASE_ACCESS_TOKEN` | Not in backend code (CLI only) | Personal access token for Supabase CLI in CI. Never in backend. | No | CI secret only | **Yes** |
| **OAuth (Google / GitHub)** | | | | | |
| `GOOGLE_CLIENT_ID` | `apps/api/src/config/env.ts`, `apps/api/src/modules/auth/oauth.service.ts` | Google OAuth client ID | No (if OAuth enabled) | From Google Cloud Console | No |
| `GOOGLE_CLIENT_SECRET` | `apps/api/src/config/env.ts`, `apps/api/src/modules/auth/oauth.service.ts` | Google OAuth client secret | No (if OAuth enabled) | From Google Cloud Console | **Yes** |
| `GITHUB_CLIENT_ID` | `apps/api/src/config/env.ts`, `apps/api/src/modules/auth/oauth.service.ts` | GitHub OAuth client ID | No (if OAuth enabled) | From GitHub Developer Settings | No |
| `GITHUB_CLIENT_SECRET` | `apps/api/src/config/env.ts`, `apps/api/src/modules/auth/oauth.service.ts` | GitHub OAuth client secret | No (if OAuth enabled) | From GitHub Developer Settings | **Yes** |
| `OAUTH_REDIRECT_BASE_URL` | `apps/api/src/config/env.ts` | Base URL for OAuth redirects (used by website/desktop) | No | `https://app.veyra.app/auth/callback` | No |
| `OAUTH_STATE_SECRET` | `apps/api/src/config/env.ts`, `apps/api/src/modules/auth/oauth-state.ts` | HMAC secret for signing OAuth state tokens (min 16 chars). **Required in production.** | Yes (prod) | Generate strong random string | **Yes** |
| **Paystack (Payments)** | | | | | |
| `PAYMENT_PROVIDER` | `apps/api/src/config/env.ts`, `apps/api/src/modules/payments/payment-provider.ts` | Payment provider: `mock` or `paystack`. `mock` rejected in production. | Yes | `paystack` | No |
| `PAYSTACK_SECRET_KEY` | `apps/api/src/config/env.ts`, `apps/api/src/modules/payments/payment-provider.ts` | Paystack secret key. **Server-only.** | Yes (if paystack) | From Paystack Dashboard → Settings → API Keys | **Yes** |
| `PAYSTACK_PUBLIC_KEY` | `apps/api/src/config/env.ts`, `apps/api/src/modules/payments/payment-provider.ts` | Paystack public key (safe for frontend) | No | From Paystack Dashboard → Settings → API Keys | No (publishable) |
| `PAYSTACK_WEBHOOK_SECRET` | `apps/api/src/config/env.ts`, `apps/api/src/modules/payments/payment-provider.ts` | Paystack webhook secret for HMAC verification. **Server-only.** | Yes (if paystack) | From Paystack Dashboard → Webhooks | **Yes** |
| `PAYMENTS_MODE` | `apps/api/src/config/env.ts`, `apps/api/src/modules/payments/payment-provider.ts` | `test` or `live` | Yes | `test` (until live approved) | No |
| `PAYMENTS_LIVE_ENABLED` | `apps/api/src/config/env.ts`, `apps/api/src/modules/payments/payment-provider.ts` | Explicit live mode enable flag | Yes | `false` (until live approved) | No |
| **Email** | | | | | |
| `EMAIL_PROVIDER` | `apps/api/src/config/env.ts`, `apps/api/src/integrations/email/email-provider.ts` | Email provider: `mock` or `smtp` | No | `mock` (until SMTP configured) | No |
| `SMTP_HOST` | `apps/api/src/integrations/email/email-provider.ts` | SMTP server hostname | No (if smtp) | Provider-specific | **Yes** |
| `SMTP_PORT` | `apps/api/src/integrations/email/email-provider.ts` | SMTP server port | No (if smtp) | `587` or `465` | No |
| `SMTP_USER` | `apps/api/src/integrations/email/email-provider.ts` | SMTP username | No (if smtp) | Provider-specific | **Yes** |
| `SMTP_PASS` | `apps/api/src/integrations/email/email-provider.ts` | SMTP password | No (if smtp) | Provider-specific | **Yes** |
| **Storage** | | | | | |
| `STORAGE_PROVIDER` | `apps/api/src/config/env.ts` | Storage provider: `mock` or `r2` | No | `mock` (until R2 configured) | No |
| `R2_ACCOUNT_ID` | Not yet implemented | Cloudflare R2 account ID | No | From Cloudflare Dashboard | **Yes** |
| `R2_ACCESS_KEY_ID` | Not yet implemented | R2 access key ID | No | From Cloudflare Dashboard | **Yes** |
| `R2_SECRET_ACCESS_KEY` | Not yet implemented | R2 secret access key | No | From Cloudflare Dashboard | **Yes** |
| `R2_BUCKET` | Not yet implemented | R2 bucket name | No | `veyra-assets` | No |
| **Updates / Releases** | | | | | |
| `UPDATE_SIGNING_KEY` | `apps/api/src/config/env.ts` | Ed25519 private key for signing desktop release metadata | No (Phase 9) | Generate with `openssl` | **Yes** |
| **Entitlements** | | | | | |
| `ENTITLEMENT_SIGNING_KEY` | `apps/api/src/config/env.ts`, `apps/api/src/modules/entitlements/entitlements.service.ts` | HMAC secret for signing offline entitlement snapshots (min 16 chars). **Required in production.** | Yes (prod) | Generate strong random string | **Yes** |

## Configuration by Environment

### Development (Local)
```bash
NODE_ENV=development
PORT=3000
API_BASE_URL=http://localhost:3000
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:3001,http://localhost:5173
PAYMENT_PROVIDER=mock
EMAIL_PROVIDER=mock
STORAGE_PROVIDER=mock
TRUST_PROXY=false
READINESS_CHECK_DB=false
OAUTH_STATE_SECRET=dev-oauth-state-secret-change-in-production
ENTITLEMENT_SIGNING_KEY=dev-entitlement-signing-key-change-in-production
```

### Production (Render)
All variables marked **Required** above must be set in the Render dashboard.
- Never commit `.env` files
- Use Render's "Environment Variables" UI for secrets
- Set `sync: false` in `render.yaml` for all secret variables
- Rotate any keys that were previously exposed in `.env` or logs

## OAuth Provider Console Configuration

### Google OAuth (Supabase Auth)
- **Authorized redirect URI**: `https://cyoavpeazeatnlnfbbag.supabase.co/auth/v1/callback`
- **Authorized JavaScript origins**: Your website origin (e.g., `https://veyra.app`)
- **Scopes**: `openid`, `email`, `profile`

### GitHub OAuth (Supabase Auth)
- **Authorization callback URL**: `https://cyoavpeazeatnlnfbbag.supabase.co/auth/v1/callback`
- **Scopes**: `user:email`, `read:user`

## Paystack Dashboard Configuration

1. **Webhook URL**: `https://api.veyra.example.com/api/v1/payments/webhook`
2. **Events to send**: `charge.success`, `subscription.create`, `subscription.disable`, `invoice.payment_failed`, `invoice.payment_succeeded`
3. **Webhook secret**: Copy to `PAYSTACK_WEBHOOK_SECRET`
4. **Allowed domains for checkout**: Add your website origin(s)

## Supabase Dashboard Configuration

1. **Project URL**: `https://cyoavpeazeatnlnfbbag.supabase.co`
2. **API Keys**:
   - `anon` / `public` → `SUPABASE_ANON_KEY`
   - `service_role` → `SUPABASE_SERVICE_ROLE_KEY` (server-only!)
3. **Authentication → Providers**:
   - Enable Google, GitHub with credentials above
   - Set **Site URL** to your website origin
   - Add **Redirect URLs** for website/desktop callbacks

## Security Notes

- **Never** commit `.env` files
- **Never** log secret values
- **Never** expose `SUPABASE_SERVICE_ROLE_KEY`, `PAYSTACK_SECRET_KEY`, `PAYSTACK_WEBHOOK_SECRET`, `OAUTH_STATE_SECRET`, `ENTITLEMENT_SIGNING_KEY`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_SECRET` to client bundles, desktop renderers, or public repositories
- Rotate any keys that were accidentally exposed
- Use distinct secrets for development and production