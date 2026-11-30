# Billing Security Audit

Scope: website/Platform API/desktop billing paths as inspected in this implementation pass. No secret values are recorded here.

| Severity | Component | Evidence | Remediation/status | Verification |
|---|---|---|---|---|
| High | Paystack webhook | Previously accepted only legacy `x-paystack-signature`; current Paystack signing format is timestamped `Paystack-Signature`. | Implemented timestamp + raw body HMAC-SHA512, 300s tolerance, all `v1` signatures and constant-time comparison; legacy header retained. | Unit tests added for valid, stale, malformed and legacy signatures; run results pending. |
| High | Credit purchase | Previously returned `503` with no catalogue or fulfillment path. | Implemented server quote from a versioned price book, immutable intent snapshot, Paystack one-time checkout, verified webhook, idempotent atomic grant. Still fail-closed when no approved book exists. | Unit tests for pricing engine; route/typecheck/build pass; live Paystack test lifecycle not run. |
| High | Pricing fallback | Country pricing synthesized a USD 29.99 monthly offer absent a published database price. | Removed synthetic offer; no configured offer now yields an empty catalogue. | Pricing service test asserts empty database remains unavailable. |
| High | Credit accounting | Reservation ownership checks are present; previous multi-query balance updates were not atomic. | Migration 0018 adds row-locking RPCs for grant/reserve/settle/release; service uses them when installed and falls back to the legacy path until then. Migration not yet applied. | 0018 unapplied; concurrency test against a real Postgres/Supabase instance remains required. |
| High | Payment fulfillment | Webhook event handling and verified transaction path exist; fulfillment is now idempotent for both subscriptions and credit purchases. | Event rows are reused on retry; credit grant keyed by intent id; Paystack transaction re-verified server-side. | Unit tests pass; end-to-end Paystack test webhook not run. |
| Medium | Mode enforcement | Account modes reject subscription-plus-modes and >2 non-subscription flags. | Added period-end validation; expired periods force `subscription: false` on read and require a fresh selection on write. | Existing unit tests cover combinations; expiry-specific test not yet added. |
| Medium | BYOK | Desktop provider architecture uses local credential handling; no verified server encrypted credential vault was found. | Do not imply API stores remote keys; verify OS secure storage and ownership before enabling BYOK cloud routing. | Not verified in this pass. |
| Medium | Checkout URLs | Checkout request accepted arbitrary redirect URLs. | Added optional `CHECKOUT_REDIRECT_ORIGINS` allowlist; when configured, success/cancel URLs must match an allowed VEYRA origin. | Allowlist enforcement not covered by a dedicated test. |

## Migration safety

Migration `0017_ai_modes_provider_metadata_documents.sql` is present as uncommitted work. The remote migration ledger currently reports only `0001`–`0008` as recorded, while later tables (including 0017) exist remotely; this mismatch must be reconciled before any `db push`. Migration `0018_credit_pricing_and_atomic_ledger.sql` was added in this pass but has **not** been applied. No production database changes were made.

## Overall assessment

The billing code path is now internally complete for test-mode subscriptions and
one-time credit purchases, but it is not production-ready. Remaining
prerequisites: apply and rehearse migration 0018, reconcile the remote migration
ledger, seed an approved price book and plan prices, configure Paystack test
credentials under the exact expected names, run the full Paystack test lifecycle
(including duplicate and out-of-order webhooks), add refunds/reconciliation,
complete a real-browser responsive pass, and separately approve live mode.
