# VEYRA Pricing and Entitlement Design

## Authority

The Platform API is the sole authority for prices, discounts, allowances,
purchases and entitlements. The Website and Desktop render Platform responses
and never submit an authoritative amount, allowance or entitlement.

No synthetic offers are generated: when no approved price book or published
plan price exists, the catalogue is empty and checkout is disabled. Money is
stored and calculated in integer minor units with currency-specific precision.

## Regional pricing architecture

- `GET /api/v1/pricing/countries` lists supported market/currency pairs.
- `GET /api/v1/pricing/resolve` (public) resolves the billing country from:
  1. an explicit customer selection (query parameter / region cookie),
  2. the persisted account country (`profiles.billing_country`, migration
     0021),
  3. trusted edge geolocation headers (only when `TRUST_GEO_HEADERS=true`),
  4. the configured `DEFAULT_BILLING_COUNTRY` fallback.
- Nationality/citizenship is never used. IP data is not exposed to clients.
- Supported Paystack merchant markets: NG (NGN, USD if eligible), ZA (ZAR),
  GH (GHS), KE (KES, USD if eligible). Other countries can be added by an
  administrator through an approved price book; no final price is invented.
- `plan_prices.manual_regional_override` distinguishes an administrator's
  configured local price from `automatic_conversion`. Manual prices win.
  Automatic conversion is display-only and is never a checkout amount.
- The Website separates "indicative USD comparison" from "actual checkout
  currency". Checkout always uses the published `plan.currency` or the quoted
  `creditQuote.currency`.

## Exchange rates (display only)

- Source: exchangerate-api.com open endpoint (`open.er-api.com`), validated for
  result, base currency, positive finite rate and provider timestamp.
- Stored in `exchange_rate_history` with source, rate, fetched time and expiry.
- Failure policy: cached non-expired → live verified fetch → expired stored
  rate marked `isStale` → no conversion display. Never zero, never hardcoded.
- Checkout never depends on a live rate request. A checkout quote snapshots
  base price, source/target currency, effective rate, rate source, timestamp,
  rounding policy, final amount and price-book version into an immutable
  intent (`credit_purchase_intents` / `subscription_checkout_intents`).

## Subscription tiers and allowances

- Plans are administrator-configured (e.g. Starter/Plus/Pro) with weekly,
  monthly and annual prices stored per currency/market in integer minor units.
- Server publication-time validation enforces, per plan and currency:
  `4 × weekly > monthly` and `12 × monthly > annual`; annual has the best
  effective rate. Larger tiers must cost more and include more usage.
- Two independent limits are enforced by the Platform:
  - `max_session_seconds` — maximum duration of a single cloud session;
  - `included_usage_seconds` — total cloud assistance included per period.
- Model-specific multipliers (`model_usage_multipliers`, basis points) make a
  premium model consume more allowance; 10000 bps = 1×. The server ignores
  client-reported multipliers. `increment_subscription_usage` locks the
  subscription row, increments and rejects an allowance overrun atomically.
- Usage records include used/remaining, period start/end, sessions count and
  model rate. A limited plan is never described as unlimited.

## Credits

- Versioned `credit_price_books`, gapless `credit_price_tiers` and
  `credit_package_presets` are administrator-controlled; publication validates
  the book before activation.
- `POST /api/v1/pricing/credits/quote` and `POST /api/v1/credits/purchase`
  recompute the server-authoritative quote; the browser never sets an amount.
- Atomic grant/reserve/settle/release RPCs (migration 0018) preserve ownership
  checks and idempotency; refunds/reversals are recorded in `payment_refunds`.
- No silent expiry is configured. Consumption may differ per model/operation;
  the pricing page explains this.

## Entitlement modes

- Active subscription is exclusive: it cannot be combined with credits, BYOK
  or local.
- Without a subscription, at most two of credits, BYOK and local may be active.
- Expiry forces a fresh mode choice; credits, BYOK credentials and local model
  files are preserved and nothing is silently charged.
- The Desktop mirrors the same rules via `shared/validation/aiModes.ts` and
  writes changes to `PUT /api/v1/account/ai-modes`; it is not a billing
  authority. Local inference stays in Electron and works offline when a model
  and runtime are installed.

## Administrator control and audit

- Roles `billing`/`admin` are checked server-side for every commercial write.
- Every change records admin ID, previous/new value, timestamp, region,
  currency, product/plan, reason and version in `admin_pricing_audit`.
- Draft → preview → publish is available through admin pricing endpoints and
  `/admin/pricing`. Preview never changes a published catalogue or an existing
  payment intent.

## Status

Implementation exists and unit-typechecks pass. Production readiness is
blocked by unapplied migrations, missing approved price books/Paystack plan
codes, unverified Paystack test lifecycle, and an incomplete real-database
concurrency/reconciliation test. See `IMPLEMENTATION-PROGRESS.md`.
