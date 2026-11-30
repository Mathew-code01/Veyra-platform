# Paystack Integration

## Existing integration

The Platform API has a Paystack provider adapter, server-side checkout initialization, transaction verification, webhook route, and a mock provider for tests. Checkout is fail-closed unless `PAYMENTS_MODE=test` and `PAYMENTS_LIVE_ENABLED=false`; this is a development safety gate, not a production launch configuration. The live flow has not been verified and no payment was initiated during this work.

The subscription checkout path reads `plan_prices` from the database and requires the configured Paystack plan code for recurring billing. The client does not set the authoritative price. Credit checkout now uses the same adapter for a one-time transaction: the quantity is quoted from an active versioned price book, an immutable intent is stored, and credits are granted only after a verified `charge.success` webhook.

## Webhook signatures

The API now accepts Paystack's timestamped `Paystack-Signature` header and retains legacy `x-paystack-signature` while accounts migrate. Timestamped checks parse every `v1` entry, enforce a 300-second time window, sign timestamp + `.` + raw-body bytes with HMAC-SHA512, and compare digest bytes using Node's constant-time comparison. The current configuration has one webhook signing secret; rotation requires deployment/config support for overlapping secrets before rotating.

The raw-body hook is configured in the Fastify app. Preserve exact request bytes through parsing. Webhook event delivery is at-least-once, so durable event uniqueness and atomic fulfillment remain necessary independently of signature verification.

Official references:

- [Paystack webhooks](https://paystack.com/docs/payments/webhooks/)
- [Paystack transaction API](https://paystack.com/docs/api/transaction/)

## Required configuration (names only)

- `PAYMENT_PROVIDER=paystack`
- `PAYMENTS_MODE` (test vs production control)
- `PAYMENTS_LIVE_ENABLED` (explicit live gate)
- `PAYSTACK_PUBLIC_KEY`
- `PAYSTACK_SECRET_KEY`
- `PAYSTACK_WEBHOOK_SECRET` (webhook signing secret, not a browser value)
- Supabase URL and server-side service credentials
- Platform API public origin and allowed website/desktop origins
- Published `plans`/`plan_prices`, including Paystack recurring plan codes
- An active `credit_price_books` row with gapless tiers and presets for each
  currency that should expose credit packages
- Optional `CHECKOUT_REDIRECT_ORIGINS` allowlist for success/cancel URLs
- Public webhook URL configured in the matching Paystack test/live dashboard

Never place secret values in source, reports, browser bundles or logs. Test and live Paystack keys and webhook destinations are separate configurations. Do not use live credentials or real charges for verification.

## Remaining launch work

Apply migration 0018 after reconciling the remote migration ledger (which
currently records only 0001–0008). Seed an approved credit price book. Run the
full Paystack test lifecycle for both a subscription and a one-time credit
purchase, including duplicate delivery and a handler retry. Add refunds,
reversals and one-time purchase reconciliation. Verify recurring renewal,
cancellation and expiry behaviour against the configured Paystack account.
Then review production configuration separately. Production migration, live mode
and production payments were not performed.
