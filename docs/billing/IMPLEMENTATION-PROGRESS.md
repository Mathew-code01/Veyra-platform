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
  path when the database has not received migration 0018 yet. The fallback is
  compatibility, not a claim of atomicity.

### Mode hardening

- `account_ai_modes` now treats a subscription as active only when its status is
  active/trialing/grace period **and** `current_period_end` is in the future.
- A read after expiry forces `subscription: false`, so the account must make a
  fresh mode selection. Local and BYOK modes remain available independently of a
  Cloud subscription.

### Website

- Pricing page now loads credit packages and quotes from the Platform:
  quantity presets, a custom quantity input, tier table, live total and savings.
- Checkout is disabled when the Platform returns a cached/unverified catalogue.
- Added a “Buy credits” entry point on the account credits page.
- Typed website client and endpoint constants extended for credit pricing,
  quoting and purchase.
- Platform contracts and SDK extended with credit pricing/quote/purchase types
  and paths.

## Verification record

Commands run on 2026-11-30:

- `npm --workspace apps/api run typecheck` — passed.
- `npm --workspace packages/contracts run typecheck` — passed.
- `npm --workspace packages/sdk run typecheck` — passed.
- `npx tsc --noEmit` (website) — passed.
- `npx eslint` on the changed website files — passed.
- `npm run build` (website) — passed; `/pricing` built as a static page that
  fetches live data at runtime.
- `npx vitest run test/unit/pricing-catalogue.test.ts test/unit/credits.test.ts test/unit/payments.test.ts test/unit/ai-modes.test.ts` — 50 tests passed.
- Full `npm test` — 190/192 passed; two unrelated route suites timed out only
  under full-suite parallel load and passed when rerun in isolation.

## Not verified / blocked

- Migration 0018 has **not** been applied to the remote Supabase project. No
  production migration was run. The remote migration ledger currently reports
  only `0001`–`0008` as recorded even though later tables exist, so the history
  must be reconciled before any `supabase db push`.
- No active credit price book or published plan prices exist remotely, so the
  pricing page currently shows empty catalogues by design.
- Paystack remains in test/mock configuration. No live payment and no real charge
  was made. `PAYMENT_PROVIDER` must be `paystack` with matching
  `PAYSTACK_SECRET_KEY` / `PAYSTACK_WEBHOOK_SECRET` names to exercise the test
  lifecycle.
- Browser interaction verification (desktop/tablet/mobile) of the new credit
  selector was limited to a production build; it still needs a real browser pass
  against a running Platform with a populated test price book.
- Desktop BYOK/local integration was reviewed but not changed in this pass.
- Refunds, provider reconciliation for one-time credit purchases, and recurring
  renewal/expiry lifecycle verification remain open.
