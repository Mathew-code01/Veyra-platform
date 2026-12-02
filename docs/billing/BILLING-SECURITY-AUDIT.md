# Billing Security Audit

Scope: Website, Platform API and Desktop billing paths as inspected on
2026-12-02. No secret values are recorded here.

| Severity | Component | Finding | Status / verification |
|---|---|---|---|
| High | Paystack webhook | Timestamped `Paystack-Signature` support was missing. | Implemented: all `v1` signatures, 300s tolerance, HMAC-SHA512 over timestamp + raw body, constant-time compare; legacy header retained. Unit tests pass; live webhook lifecycle not run. |
| High | Credit purchase | Previously returned 503 with no catalogue or fulfilment. | Server quote from versioned book, immutable intent, verified webhook, idempotent atomic grant. Fail-closed without an approved book. Unit tests pass; real Paystack test lifecycle not run. |
| High | Pricing fallback | Country pricing synthesized a USD offer when the DB was empty. | Removed. Empty catalogue means no purchasable offer. Tests pass. |
| High | Credit accounting | Legacy balance updates were not atomic. | Migration 0018 RPCs grant/reserve/settle/release with row locks and idempotency keys; service falls back when absent. Migration unapplied; real-Postgres concurrency test outstanding. |
| High | Usage metering | `recordCloudUsage` overwrote instead of incrementing and accepted a client multiplier. | Rewritten: server multiplier only, per-session limit enforced, atomic RPC (`increment_subscription_usage`, migration 0021) with fail-closed optimistic fallback. 17 unit tests pass; migration unapplied. |
| High | Publication validation | Invalid tier/interval relations could be published. | Publication-time `validateCreditPriceBook` and `validateSubscriptionOfferSet` checks added; failures return 400. Unit tests for the underlying validators pass; route-level admin test not added. |
| High | Country detection | Guests were assigned the first country (NG) and geo headers were trusted blindly. | Public resolver with explicit > account > trusted geo > default precedence, header validation and opt-in `TRUST_GEO_HEADERS`. 10 unit tests pass. |
| High | Exchange rates | Hardcoded mock rates were used for USD display. | Verified provider with strict response/timestamp validation, persisted metadata and stale policy; 5 unit tests pass. No live provider outage drill performed. |
| Medium | Mode enforcement | Combination rules existed but Desktop had no validator or write-back. | Shared Desktop validator and Platform write-back added; Platform rules still authoritative. Unit tests pass; end-to-end mode transition not run. |
| Medium | BYOK | OS-backed credential storage exists on Desktop; Platform stores metadata only. | Verified by code review and existing Desktop tests; no raw secret crosses IPC or is exposed to the Website. |
| Medium | Checkout URLs | Redirect URLs were previously unconstrained. | `CHECKOUT_REDIRECT_ORIGINS` allowlist exists; no dedicated test added. |
| Medium | Account country | New `profiles.billing_country` column requires migration 0021. | Endpoint degrades to `persisted: false` when the column is absent; no data is lost. |

## Migration safety

Migrations 0017–0021 are unapplied locally in the sense that no remote database
change was made in this work. The remote migration ledger reportedly records
only 0001–0008 while later tables exist; reconcile the history before any
`supabase db push`. No production migration was run. Migration 0021 adds only
`profiles.billing_country` and `increment_subscription_usage`; it seeds no
commercial values.

## Secret handling

The pre-existing uncommitted `veyra-platform/.env.example` contains real-looking
credential values and Stripe variable names that do not match the Paystack-only
provider configuration. It must be reviewed/scrubbed by its owner before being
committed; it was deliberately excluded from the implementation commit.

## Overall assessment

The billing code paths are internally complete for test-mode subscriptions and
one-time credit purchases and unit-tested. They are **not production-ready**.
Outstanding prerequisites: remote migration approval/reconciliation, approved
price books and plan prices, Paystack test credentials and merchant currency
confirmation, real Postgres concurrency/refund tests, full Paystack webhook and
renewal lifecycle verification, real-browser responsive QA, and a final
production configuration review.
