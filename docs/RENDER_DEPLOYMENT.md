# VEYRA Platform — Render deployment readiness

This service is a Fastify/TypeScript API in an npm workspace. It is independently
deployable. No paid resource is created by this repository; `render.yaml` is a
blueprint you can review before applying.

## Build and start (verified locally)

- Build: `npm install && npm run build`
- Start: `npm start` (runs `node dist/apps/api/src/main.js`)
- Node: 20 or newer (`engines.node >= 20`). Set `NODE_VERSION=20` in Render.
- Bind: the process listens on `0.0.0.0` in production and uses Render's `PORT`.
- Health: `GET /api/v1/health` or `GET /health`
- Readiness: `GET /api/v1/ready` or `GET /ready` (checks Supabase in production)

## Required environment variables (configure in Render, never commit values)

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Must be `production`. |
| `HOST` | `0.0.0.0` for Render. |
| `SUPABASE_URL` | Supabase project URL. |
| `SUPABASE_ANON_KEY` | Public anon key (used for user-scoped clients). |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only admin client. Never expose to clients. |
| `OWNER_EMAIL` | Exact founder email used for server-side owner provisioning. |
| `ENTITLEMENT_SIGNING_KEY` | HMAC key for offline entitlement snapshots (min 16 chars). |
| `OAUTH_STATE_SECRET` | HMAC key for signed OAuth state (min 16 chars). |
| `PAYMENT_PROVIDER` | `paystack` in production; `mock` is rejected at startup. |
| `PAYSTACK_SECRET_KEY` | Server-only Paystack secret. |
| `PAYSTACK_WEBHOOK_SECRET` | HMAC secret for webhook verification. |
| `PAYMENTS_MODE` | `test` until live lifecycle is explicitly verified. |
| `PAYMENTS_LIVE_ENABLED` | `false` while in test mode. |
| `ALLOWED_ORIGINS` | Comma-separated explicit VEYRA origins; `*` rejected in production. |
| `CHECKOUT_REDIRECT_ORIGINS` | Allowlist for post-checkout browser redirects. |
| `API_BASE_URL` | Public base URL of this deployed service. |

## Optional environment variables

| Variable | Purpose |
|---|---|
| `PAYSTACK_PUBLIC_KEY` | Client-visible Paystack public key, if needed by a client. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth. |
| `OAUTH_REDIRECT_BASE_URL` | OAuth redirect base. |
| `EMAIL_PROVIDER`, `SMTP_*` | Email delivery (defaults to mock). |
| `STORAGE_PROVIDER`, `R2_*` | Storage (defaults to mock; no paid dependency required). |
| `UPDATE_SIGNING_KEY` | Signs desktop release metadata. |
| `DATABASE_URL` | Optional direct Postgres connection. |
| `LOG_LEVEL` | `info` recommended; never set `trace` in production. |
| `API_VERSION` | Defaults to `v1`. |
| `REQUEST_ID_HEADER` | Defaults to `X-Request-Id`. |

## Development / test only

`NODE_ENV=development` or `test`, `PAYMENT_PROVIDER=mock`, local `ALLOWED_ORIGINS`
(e.g. `http://localhost:5173`), and local Supabase credentials. Do not reuse dev
secrets in production.

## Security configuration applied at startup

- `TRUST_PROXY=true` only behind Render's proxy. When false, `X-Forwarded-For`
  and `X-Real-IP` are ignored, preventing rate-limit spoofing.
- Central rate limiting covers auth, checkout, credits, subscriptions, payment
  status polling, webhooks, admin, AI, documents, search/list and generic API
  traffic. Auth routes keep their own dedicated limiters.
- `RATE_LIMIT_STORE=memory` is a per-process fallback. The service logs a
  production warning about this. **Use exactly one Render instance**, or add a
  shared store before scaling horizontally. Do not claim distributed limits
  while the memory store is active.
- `API_BODY_LIMIT_BYTES`, `REQUEST_TIMEOUT_MS`, `READINESS_TIMEOUT_MS`,
  `SHUTDOWN_TIMEOUT_MS` have safe defaults and may be tuned server-side.

## Deploy checklist (manual review before publishing)

1. Create the Render Web Service from `render.yaml` or configure manually.
2. Set Node version 20 and the build/start commands above.
3. Fill every required variable in Render; never commit `.env` files.
4. Confirm `PAYMENTS_MODE=test` and `PAYMENTS_LIVE_ENABLED=false`.
5. Confirm `ALLOWED_ORIGINS` and `CHECKOUT_REDIRECT_ORIGINS` contain only VEYRA origins.
6. Start with one instance while `RATE_LIMIT_STORE=memory`.
7. Verify `GET /health` returns 200 and `GET /ready` reports the database as reachable.
8. Verify `GET /api/v1/pricing/plans?country=ZA&currency=ZAR` and
   `GET /api/v1/pricing/credits?country=NG&currency=NGN` return controlled responses.
9. Verify webhook signature failures return 400 and do not write records.
10. Confirm the founder email is verified in Supabase before expecting owner provisioning.
11. Only after a real Paystack test-mode lifecycle is verified, consider separate
    approval for live mode.

## Client API base URL (no guessed hostname)

- Website: set `NEXT_PUBLIC_API_BASE_URL` to the deployed service URL.
- Desktop: set `VITE_API_URL` to the same URL in the build environment.
- Both send bearer tokens; CORS must include the deployed website origin.
- Electron is not secured by CORS — every protected route still verifies JWTs
  and server-side roles.
