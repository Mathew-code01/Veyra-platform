# Billing Implementation Progress

Updated: 2026-12-02

## Implemented in this pass

### Regional country and currency resolution

- Added `apps/api/src/modules/pricing/country-resolution.service.ts`:
  - explicit customer selection > persisted account country > trusted edge
    geolocation > configured default (`DEFAULT_BILLING_COUNTRY`);
  - edge headers (`cf-ipcountry`, `x-vercel-ip-country`, `x-country-code`)
    are ignored unless `TRUST_GEO_HEADERS=true` (deploy only behind a trusted
    proxy). Unknown sentinel codes (`XX`, `ZZ`, `T1`) are rejected;
  - no IP or precise location is returned to clients.
- Added `GET /api/v1/pricing/resolve` (public) and rewrote
  `GET /api/v1/pricing/detect` (authenticated) to use the resolver.
- Added `PUT /api/v1/account/billing-country` for authenticated users, backed
  by `profiles.billing_country` (migration 0021, unapplied). Without that
  column the endpoint responds with `persisted: false` and display still works.
- Website pricing page now resolves the region server-side for anonymous and
  signed-in visitors, shows country + currency selectors, persists an explicit
  choice in a `SameSite=Lax` cookie and localStorage, and writes the account
  preference for authenticated users.
- Paystack market/currency capability is explicit: NG → NGN + USD (eligible
  merchants), ZA → ZAR, GH → GHS, KE → KES + USD (eligible merchants). A USD
  selection is a display-only indicative comparison where USD collection is
  not configured for the merchant.

### Verified exchange-rate display

- Added `apps/api/src/modules/pricing/verified-exchange-rate.service.ts`:
  - source: `https://open.er-api.com/v6/latest/{BASE}`
    (exchangerate-api.com open endpoint; includes provider and a timestamp);
  - validates `result`, base currency, positive finite rate and a timestamp
    that is not implausibly in the future;
  - persists source/rate/timestamp/expiry in `exchange_rate_history`;
  - stale policy: expired stored rate may be displayed with `isStale: true`;
    no rate means no conversion display, never zero and never a hardcoded rate;
  - `/exchange/rate`, `/exchange/latest` and `/exchange/convert` now use this
    verified service and return `source`, `rateTimestamp`, `isStale` and
    `isDisplayOnly: true`.
- Checkout amounts are never recalculated from exchange rates. Subscription
  checkout re-reads the published price and stores an immutable intent; credit
  checkout stores a versioned quote snapshot in `credit_purchase_intents`.

### Plan allowances, tiers and model multipliers

- `GET /api/v1/pricing/plans` now returns per-offer `tier`,
  `maxSessionSeconds`, `includedUsageSeconds`, `modelUsageMultipliers`,
  `creditsPurchasable`, `priceVersion` and `pricingMode`
  (`manual_regional_override` vs `automatic_conversion`), with 42703 fallbacks
  for databases before migrations 0013/0019/0020.
- Website plan cards display included usage, maximum single-session duration,
  model multipliers and whether the price is manually configured or converted.
- `recordCloudUsage` now enforces the per-session limit separately from the
  period allowance, ignores client-supplied multipliers, and increments usage
  atomically through `increment_subscription_usage` (migration 0021). A bounded
  optimistic fallback fails closed when a race would overspend the allowance.
  Added tests for accumulation, exhaustion, session limits and server-side
  multipliers.

### Administrator pricing control

- Existing admin endpoints for draft/create/publish/archive/update price books,
  plan prices, plan allowances, exchange rates and audit history are preserved.
- Added publication-time validation:
  - `publishPriceBook` validates tiers/presets through `validateCreditPriceBook`
    before any book is activated;
  - `updatePlanPrice` validates weekly/monthly/annual relationships using
    `validateSubscriptionOfferSet` before writing, and maps validation failures
    to HTTP 400.
- Added `POST /api/v1/admin/pricing/price-books/:id/preview`, which shows the
  customer view (credit presets and published plan offers) for a selected
  market from a draft book without activating it.
- Fixed audit region to record the selected region instead of a currency code.
- Website admin pricing page (`/admin/pricing`) provides forms for price books,
  plan prices/allowances, a customer preview and the pricing audit trail. All
  authorization is enforced server-side by `billing`/`admin` role.
- Extended contracts and SDK with country resolution, allowance metadata,
  billing country, cloud allowance and subscription usage paths/types.

### Contract repairs

- Restored `GET /api/v1/usage/cloud-allowance` (removed by earlier uncommitted
  work) with a `requestId`-bearing response shape matching the SDK/Website.
  Desktop and Website both consume this authoritative allowance.
- `GET /api/v1/usage` now always returns `requestId`.
- `getStoredExchangeRate` no longer hides expired rows, making the stale-rate
  policy reachable and auditable.

### Desktop integration

- `refreshAccount()` now uses `Promise.allSettled` so a missing optional
  endpoint cannot break sign-in or profile updates.
- Added authoritative allowance, subscription tier, billing region,
  AI-mode and BYOK metadata to the account snapshot; added typed preload
  contracts and a shared usage-mode validator.
- Added `platform:set-ai-modes` (validated locally, written to the Platform).
- Account UI displays tier, used/remaining allowance, renewal date, expiry
  warnings, region and permitted mode combinations.

## Verification record

Commands run on 2026-12-01/02:

- Platform root `npm run typecheck` — passed (api, contracts, sdk).
- Platform root `npm test` — **234/234** api tests passed; contracts/sdk have
  no test files (`--passWithNoTests`).
- Platform targeted suites: country resolution (10), verified exchange rates
  (5), usage metering (17), pricing catalogue (12) — all passed.
- Website `pnpm run typecheck`, `pnpm run lint`, `pnpm run test` — passed
  (30 tests).
- Website `pnpm run build` — passed; `/pricing` and `/admin/pricing` compile.
- Desktop `npm run typecheck` — passed; `npm test` — **335/335** passed.
- Platform `npm run lint` — **blocked by a pre-existing empty
  `eslint.config.js`** (ESLint 9 refuses to lint with no configuration). This
  was not introduced by this work.

## Not verified / blocked

- No production migration was applied. Migrations 0017–0021 remain unapplied;
  the remote migration ledger reportedly records only 0001–0008 while some
  later tables exist. Reconcile before any `supabase db push`.
- No active credit price book or published plan prices exist remotely, so the
  pricing page shows empty catalogues by design.
- Paystack remains in test/mock configuration; no live payment, real charge or
  real test-mode Paystack checkout lifecycle was performed. Merchant currency
  eligibility for USD must be confirmed in the Paystack dashboard.
- No real Postgres was available to exercise `increment_subscription_usage`,
  `grant_credits_atomic` or refund SQL functions.
- Browser visual/responsive click-through (1440/1280/1024/768/390/360) and a
  full authenticated end-to-end payment lifecycle remain incomplete.
- Subscription reconciliation is still a stub; subscription refunds require
  manual reconciliation; renewal/cancellation/expiry against Paystack is not
  verified.
