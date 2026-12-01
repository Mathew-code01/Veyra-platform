# Billing Implementation Progress

Updated: 2026-11-30

## Implemented in this pass

### Server-authoritative pricing engine

- Added `apps/api/src/modules/pricing/pricing-catalogue.ts`: a pure, integer-only
  pricing module that validates and presents subscription offers and credit
  price books.
- Enforces the commercial relationships `4 × weekly > monthly` and
  `12 × monthly > yearly`. An annual offer must also be strictly cheaper than
  twelve monthly invoices.
- Annual discount and equivalent-monthly values are derived server-side; no
  browser-calculated or hardcoded price is treated as authoritative.
- Credit price books are versioned per region/currency with gapless, strictly
  improving unit-price tiers, a minimum/maximum quantity and a quantity step.
- Unit prices are rounded up to the next minor unit so rounding never
  undercharges.

### Credit pricing API

- Added `apps/api/src/modules/pricing/credit-pricing.service.ts` to load the
  active `credit_price_books`, tiers and presets, validate them, and produce
  public presentations and quotes.
- Added:
  - `GET /api/v1/pricing/credits?country=..&currency=..`
  - `POST /api/v1/pricing/credits/quote`
- Both endpoints return an empty catalogue / `503` when no active approved price
  book exists. They never synthesize a price.
- Added a last-known-good cache for display only; cached responses set
  `checkoutAvailable: false`.

### Credit checkout and fulfillment

- `POST /api/v1/credits/purchase` now:
  1. accepts only `quantity`, `currency`, optional `country`, and redirect URLs;
  2. reloads the active price book and recomputes the quote server-side;
  3. creates a Paystack transaction (no recurring plan code);
  4. stores an immutable `credit_purchase_intents` snapshot (price book id,
     pricing version, quantity, unit price, total).
- `payments.service.ts` verifies `charge.success` webhooks, re-verifies the
  transaction with Paystack, compares amount/currency, grants credits with the
  idempotency key `credit_purchase:<intent-id>`, and only then marks the intent
  paid.
- Webhook event persistence now reuses an existing unprocessed event row, so a
  handler retry does not fail on the provider/event uniqueness constraint.
- Post-checkout redirects can be constrained with
  `CHECKOUT_REDIRECT_ORIGINS` (comma-separated VEYRA-owned origins).

### Atomic credit ledger

- Added `supabase/migrations/0018_credit_pricing_and_atomic_ledger.sql`:
  - `credit_price_books`, `credit_price_tiers`, `credit_package_presets`;
  - credit purchase intent snapshot columns;
  - `grant_credits_atomic`, `reserve_credits_atomic`,
    `settle_reservation_atomic`, `release_reservation_atomic`.
- The SQL functions lock the credit account row (`for update`) and deduplicate on
  the ledger/reservation idempotency key in one transaction.
- `credits.service.ts` calls the RPCs when present and falls back to the legacy
  path when the database has not received migration 0018 yet.

### Mode hardening

- `account_ai_modes` now treats a subscription as active only when its status is
  active/trialing/grace period **and** `current_period_end` is in the future.
- A read after expiry forces `subscription: false`, so the account must make a
  fresh mode selection. Local and BYOK modes remain available independently of a
  Cloud subscription.

### Regional pricing and admin price books (NEW)

- Added `supabase/migrations/0019_subscription_allowances_exchange_history_audit.sql`:
  - `plans.max_session_seconds`, `plans.included_usage_seconds`,
    `plans.model_usage_multipliers`, `plans.credits_purchasable`,
    `plans.region_restricted`, `plans.available_regions`;
  - `exchange_rate_history` table with rate, source, timestamp, expiry;
  - `admin_pricing_audit` table for all commercial changes;
  - `subscription_usage` table for per-period usage tracking;
  - `payment_refunds` table for refund/reversal records.
- Added `apps/api/src/modules/admin/price-book.service.ts`:
  - `createPriceBook`, `publishPriceBook`, `archivePriceBook`, `updatePriceBook`;
  - `updatePlanAllowance`, `updatePlanPrice`;
  - `listPriceBooks`, `listPricingAudit`;
  - `storeExchangeRate`, `getStoredExchangeRate`.
- Added admin routes:
  - `GET /api/v1/admin/pricing/price-books` (list, incl. drafts)
  - `POST /api/v1/admin/pricing/price-books` (create draft)
  - `POST /api/v1/admin/pricing/price-books/:id/publish`
  - `POST /api/v1/admin/pricing/price-books/:id/archive`
  - `PATCH /api/v1/admin/pricing/price-books/:id`
  - `POST /api/v1/admin/pricing/plans/:planId/price`
  - `POST /api/v1/admin/pricing/plans/:planId/allowance`
  - `GET /api/v1/admin/pricing/audit`
  - `POST /api/v1/admin/pricing/exchange-rates`
  - `GET /api/v1/admin/pricing/exchange-rates/:baseCurrency/:targetCurrency`
- All admin routes require `billing` or `admin` role; audit read also allows
  `auditor`. All changes are recorded in `admin_pricing_audit`.

### Usage metering

- Added `apps/api/src/modules/subscriptions/usage-metering.service.ts`:
  - `checkUsageEntitlement` - checks if a user can start a cloud AI session
    under their plan allowance (max session duration, per-period usage,
    model-specific multipliers)
  - `recordCloudUsage` - records cloud AI usage against a subscription
    allowance with atomic increment
  - `getUsageState` - returns current usage state for a subscription period
  - `getModelMultiplierBps` - returns model-specific usage multiplier in bps
- Added `apps/api/src/modules/subscriptions/usage-metering.routes.ts`:
  - `GET /api/v1/subscriptions/usage/entitlement` - check usage entitlement
  - `POST /api/v1/subscriptions/usage/record` - record cloud AI usage
  - `GET /api/v1/subscriptions/usage/state` - get current usage state
- All usage metering routes require authenticated user access.

### Exchange rate auto-fetch

- Added `apps/api/src/modules/pricing/exchange-rate-fetch.service.ts`:
  - `fetchAndStoreExchangeRates` - fetches rates from Frankfurter.app (ECB
    data) and stores them in `exchange_rate_history`
  - `getExchangeRateWithFallback` - returns best available rate (stored
    non-expired, live fetch, or expired stored rate as fallback)
  - Never uses unverified rates; never silently replaces valid prices with zero
- Added routes:
  - `POST /api/v1/pricing/rates/fetch` (admin only) - fetch and store rates
  - `GET /api/v1/pricing/rates/:baseCurrency/:targetCurrency` - get rate with
    fallback

### Website

- Pricing page now loads credit packages and quotes from the Platform:
  quantity presets, a custom quantity input, tier table, live total and savings.
- Checkout is disabled when the Platform returns a cached/unverified catalogue.
- Added USD equivalent display next to local prices (presentation only;
  checkout always charges in `plan.currency`).
- Added a “Buy credits” entry point on the account credits page.
- Typed website client and endpoint constants extended for credit pricing,
  quoting and purchase.
- Platform contracts and SDK extended with credit pricing/quote/purchase types
  and paths.

## Verification record

Commands run on 2026-12-01:

- `npm --workspace apps/api run typecheck` — passed.
- `npm --workspace packages/contracts run typecheck` — passed.
- `npm --workspace packages/sdk run typecheck` — passed.
- `npx tsc --noEmit` (website) — passed.
- `npm run build` (website) — passed; `/pricing` built as a static page that
  fetches live data at runtime.
- `npx vitest run test/unit/pricing-catalogue.test.ts test/unit/credits.test.ts test/unit/payments.test.ts test/unit/ai-modes.test.ts test/unit/pricing-cache.test.ts` — 57 tests passed.
- `npx vitest run test/unit/usage-metering.test.ts test/unit/exchange-rate-fetch.test.ts` — 17 tests passed.
- Full `npm test` — 209/212 passed; 3 pre-existing failures unrelated to this
  work (cloud-cost-limit, health).

## Not verified / blocked

- Migration 0018, 0019, 0020 have **not** been applied to the remote Supabase
  project. No production migration was run. The remote migration ledger
  currently reports only `0001`–`0008` as recorded even though later tables
  exist, so the history must be reconciled before any `supabase db push`.
- No active credit price book or published plan prices exist remotely, so the
  pricing page currently shows empty catalogues by design.
- Paystack remains in test/mock configuration. No live payment and no real
  charge was made. `PAYMENT_PROVIDER` must be `paystack` with matching
  `PAYSTACK_SECRET_KEY` / `PAYSTACK_WEBHOOK_SECRET` names to exercise the test
  lifecycle.
- Browser interaction verification (desktop/tablet/mobile) of the new credit
  selector was limited to a production build; it still needs a real browser pass
  against a running Platform with a populated test price book.
- Desktop BYOK/local integration was reviewed but not changed in this pass.
- Refunds, provider reconciliation for one-time credit purchases, and recurring
  renewal/expiry lifecycle verification remain open.
