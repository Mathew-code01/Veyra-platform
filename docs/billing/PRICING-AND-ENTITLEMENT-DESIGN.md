# VEYRA Pricing and Entitlement Design

## Authority and current implementation

The Platform API is the pricing and entitlement authority. Public subscription offers are read from published `plans` and `plan_prices`; checkout independently re-reads the selected active server-side price. The website must display the API response and must never submit an amount as authority. Regional offers are explicitly configured and are not currency conversions.

The pricing service previously synthesized a USD monthly offer when the database returned no published prices. That fallback has been removed: an empty catalogue now means no purchasable offer. Existing configured database prices are preserved.

| Offer | Source of truth | Current status |
|---|---|---|
| Weekly/monthly/yearly subscription | `plans`, `plan_prices` | Checkout supports these intervals, subject to published row and Paystack plan configuration. Commercial relationships are not yet validated by a catalogue publication workflow. |
| Credit packages/custom quantity | No approved package catalogue found | Disabled. `POST /api/v1/credits/purchase` returns `503 CREDIT_PURCHASE_NOT_CONFIGURED`; no amount is accepted as a purchasable price. |
| BYOK/local modes | Account mode and desktop provider/local services | Mode flags exist; credential readiness and local readiness are not yet fully enforced centrally. |

## Commercial configuration required

An authorized owner must supply approved regional currency prices, weekly/monthly/yearly values, credit quantity tiers, supported custom quantity bounds, any discount rules, tax display rules, renewal configuration, and whether any grace period is offered. Do not seed invented amounts. Store money as integer minor units. Validate, before publication, `4 * weekly > monthly` and `12 * monthly > annual` per currency/region. For annual offers, calculate savings from configured values: `(12 * monthly - annual) / (12 * monthly)`. Credit tier unit prices must decrease across the approved tiers; all calculations use integer minor units with explicit rounding rules.

Price changes should be versioned/effective-dated and should not alter checkout intents already created. Checkout copies amount, currency, product, interval, user and provider reference into an immutable intent. A database publication transaction should reject invalid price relationships rather than relying on the website.

## Entitlements

An active, paid subscription is exclusive and authoritative through its verified paid period. Otherwise the account may select at most two among credits, BYOK and local. The API must reject subscription plus any other mode and all three non-subscription modes. A transition must preserve balance, credentials and local files; it must not silently evict a mode. Expiry requires a user-selected valid combination before cloud access continues. Local inference remains a desktop operation and may remain available offline when runtime/model readiness is confirmed locally.

Current `account_ai_modes` validation covers the combination count, but current-period expiry and readiness validation need completion before describing it as production entitlement enforcement.

## Checkout and fulfillment invariants

1. Authenticate from the Platform API session, never a browser-supplied user ID.
2. Resolve product/price server side and persist an immutable pending intent.
3. Initialize Paystack with integer minor units, currency and a unique reference.
4. Verify successful provider status, reference, amount, currency, customer and intent before fulfillment.
5. Fulfill one time under a unique idempotency key and a database transaction.
6. Credit reservations, settlement, release and ledger entries must be atomic and user-owned.
7. A browser callback is status-display only; it cannot grant value.

## Status

Subscription checkout and payment-intent infrastructure exist. Credit payment fulfilment, authoritative credit prices, complete transactional webhook fulfilment, subscription renewal lifecycle verification, and readiness-backed mode selection remain incomplete. See [IMPLEMENTATION-PROGRESS.md](./IMPLEMENTATION-PROGRESS.md).
