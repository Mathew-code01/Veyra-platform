# Paystack Integration

## Existing integration

The Platform API has one payment provider: Paystack (plus an in-memory mock for
tests). Checkout initialization, transaction verification, status lookup,
webhook processing, refunds and reconciliation routes are server-side. The
Website and Desktop never receive provider secrets and never grant entitlements
from a return URL.

Checkout is fail-closed unless `PAYMENTS_MODE=test` and
`PAYMENTS_LIVE_ENABLED=false`. No live payment was performed and live mode was
not enabled during this work.

## Supported currencies (official documentation)

Verified from `https://support.paystack.com/en/articles/2130690`:

| Merchant country | Currencies it can collect |
|---|---|
| Nigeria | NGN, USD (eligible businesses with a USD domiciliary account) |
| Kenya | KES, USD (eligible businesses with a USD bank account) |
| Ghana | GHS |
| South Africa | ZAR |
| Côte d'Ivoire | XOF |

International cardholders can pay a South African merchant in ZAR; that does
**not** mean the merchant can collect USD. The Website therefore treats any
USD figure for ZAR/GHS markets as an indicative comparison and states that
checkout charges the published local currency. Actual USD checkout is only
offered for markets where the merchant is configured for USD. Verify USD in the
Paystack Dashboard before enabling it; do not infer capability from the
customer's card.

## Webhook signatures

The API accepts Paystack's timestamped `Paystack-Signature` header and the
legacy `x-paystack-signature` during migration. Timestamped checks parse all
`v1` entries, enforce a 300-second window, sign `timestamp + "." + raw body`
with HMAC-SHA512, and compare with `crypto.timingSafeEqual`. The raw-body
parser is configured in the Fastify app so HMAC input bytes are preserved.
Event delivery is at-least-once; durable event uniqueness and atomic fulfilment
are enforced independently of signatures.

## Checkout invariants

1. Authenticate from the Platform session; never trust a browser user ID.
2. Resolve product/price server-side and store an immutable pending intent.
3. Use integer minor units, the published currency and a unique reference.
4. Re-verify the transaction with Paystack on a successful webhook.
5. Fulfil once under a unique idempotency key in a database transaction.
6. Browser callbacks are status display only.

Credit amounts use a server quote snapshot (price-book version, quantity, unit
price, total). Subscription amounts use the published `plan_prices` row. No
exchange rate is applied at checkout.

## Required configuration (names only)

- `PAYMENT_PROVIDER=paystack`
- `PAYMENTS_MODE` and `PAYMENTS_LIVE_ENABLED`
- `PAYSTACK_PUBLIC_KEY`, `PAYSTACK_SECRET_KEY`, `PAYSTACK_WEBHOOK_SECRET`
- Published `plans` / `plan_prices` including verified Paystack plan codes
- An active approved `credit_price_books` entry with tiers/presets per currency
- Optional `CHECKOUT_REDIRECT_ORIGINS` allowlist
- Public webhook URL configured in the matching Paystack test dashboard
- Supabase service credentials and reconciled migration history

Never place secret values in source, reports, browser bundles or logs.

## Remaining launch work

Apply and rehearse migrations 0017–0021 after reconciling the remote ledger,
seed approved price books and plan prices, configure Paystack test credentials
under the exact names above, run the full test-mode lifecycle for a
subscription and a one-time credit purchase (including duplicate and
out-of-order webhooks), verify recurring renewal/cancellation/expiry, complete
reconciliation and subscription refund handling, and separately review
production configuration. Production migration, live mode and live payments
were not performed.
