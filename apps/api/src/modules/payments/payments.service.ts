import { getSupabaseAdmin, getSupabaseUser } from '../../integrations/supabase/client.js';
import { getEnv } from '../../config/env.js';
import { createPaymentProvider } from './payment-provider.js';
import { grantCreditsAtomic, refundCreditPurchaseAtomic } from '../credits/credits.service.js';
import type { CreditQuote } from '../pricing/pricing-catalogue.js';

/**
 * Restrict post-checkout redirects to configured VEYRA origins. A checkout URL
 * is user-visible and can leak tokens if the Platform accepts an arbitrary
 * destination from the browser.
 */
function assertTrustedRedirect(url: string, label: string): void {
  const allowed = (getEnv().CHECKOUT_REDIRECT_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (allowed.length === 0) return;

  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    throw new Error(`${label} must be an absolute URL.`);
  }
  if (!allowed.includes(origin)) {
    throw new Error(`${label} origin is not an allowed VEYRA origin.`);
  }
}

export function getPaymentProviderConfig() {
  const env = getEnv();
  const providerName = env.PAYMENT_PROVIDER ?? 'mock';

  if (providerName === 'paystack') {
    return {
      providerName: 'paystack' as const,
      config: {
        secretKey: env.PAYSTACK_SECRET_KEY ?? '',
        publicKey: env.PAYSTACK_PUBLIC_KEY ?? '',
        webhookSecret: env.PAYSTACK_WEBHOOK_SECRET ?? '',
        isLive: env.PAYMENTS_LIVE_ENABLED === 'true',
      },
    };
  }

  return { providerName: 'mock' as const };
}

/**
 * Create a checkout session for a subscription.
 * Returns a checkout URL that redirects the user to the payment provider.
 */
export async function createCheckoutSession(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
  userEmail: string,
  planId: string,
  billingInterval: 'weekly' | 'monthly' | 'yearly',
  currency: string,
  successUrl: string,
  cancelUrl: string,
) {
  const env = getEnv();
  if (env.PAYMENTS_MODE !== 'test' || env.PAYMENTS_LIVE_ENABLED !== 'false') {
    throw new Error('Checkout is restricted to test mode until production payments are explicitly approved.');
  }
  assertTrustedRedirect(successUrl, 'Success URL');
  assertTrustedRedirect(cancelUrl, 'Cancel URL');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userEmail)) throw new Error('A verified account email is required for checkout.');

  const normalizedCurrency = currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalizedCurrency)) throw new Error('Unsupported billing currency.');

  // Get plan for price reference
  const { data: plan, error: planError } = await adminClient
    .from('plans')
    .select('id, family, is_active, is_published, is_dev_fixture')
    .eq('id', planId)
    .eq('is_active', true)
    .eq('is_published', true)
    .eq('is_dev_fixture', false)
    .eq('family', 'cloud')
    .single();

  if (planError || !plan) throw new Error('Plan not found');

  const { data: planPrice, error: priceError } = await adminClient
    .from('plan_prices')
    .select('price_cents, currency, billing_interval, is_active, provider_price_id')
    .eq('plan_id', planId)
    .eq('billing_interval', billingInterval)
    .eq('currency', normalizedCurrency)
    .eq('is_active', true)
    .gt('price_cents', 0)
    .single();

  if (priceError || !planPrice || !planPrice.is_active) {
    throw new Error('No published price is available for this plan, billing interval, and currency.');
  }

  const { providerName: checkoutProviderName, config: checkoutConfig } = getPaymentProviderConfig();
  if (checkoutProviderName === 'paystack' && !planPrice.provider_price_id) {
    throw new Error('Recurring Paystack plan configuration is required before checkout can start.');
  }

  // Validate the commercial offer before creating any payment-provider customer state.
  const { data: customer, error: customerError } = await adminClient
    .from('payment_customers')
    .select('provider_customer_id')
    .eq('user_id', userId)
    .single();

  let providerCustomerId: string;
  if (customerError || !customer) {
    const { providerName, config } = getPaymentProviderConfig();
    const provider = createPaymentProvider(providerName, config);
    const { customerId } = await provider.createCustomer(userEmail, { userId });
    providerCustomerId = customerId;

    const { error: customerInsertError } = await adminClient
      .from('payment_customers')
      .insert({ user_id: userId, provider_customer_id: providerCustomerId, provider: providerName });
    if (customerInsertError) throw customerInsertError;
  } else {
    providerCustomerId = customer.provider_customer_id;
  }

  // Create checkout session in payment provider
  const checkoutProvider = createPaymentProvider(checkoutProviderName, checkoutConfig);
  const { checkoutUrl, sessionId } = await checkoutProvider.createCheckoutSession({
    customerId: providerCustomerId,
    customerEmail: userEmail,
    priceId: `${planPrice.price_cents}:${normalizedCurrency}`,
    ...(checkoutProviderName === 'paystack' ? { subscriptionPlanCode: planPrice.provider_price_id! } : {}),
    successUrl,
    cancelUrl,
    metadata: { userId, planId, billingInterval },
  });

  const { error: intentError } = await adminClient.from('subscription_checkout_intents').insert({
    user_id: userId,
    plan_id: planId,
    billing_interval: billingInterval,
    amount_cents: planPrice.price_cents,
    currency: normalizedCurrency,
    provider: checkoutProviderName,
    provider_reference: sessionId,
    status: 'pending',
  });
  if (intentError) throw intentError;

  return { checkoutUrl, sessionId };
}

/**
 * Create a one-time Paystack checkout for a credit package.
 *
 * The quote must come from quoteCreditPurchaseFromDb; this function never
 * trusts a client-supplied amount. The intent stores an immutable snapshot of
 * the price book version, quantity and unit price so fulfillment can verify the
 * payment against the exact offer that was shown.
 */
export async function createCreditCheckoutSession(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
  userEmail: string,
  quote: CreditQuote,
  successUrl: string,
  cancelUrl: string,
) {
  const env = getEnv();
  if (env.PAYMENTS_MODE !== 'test' || env.PAYMENTS_LIVE_ENABLED !== 'false') {
    throw new Error('Checkout is restricted to test mode until production payments are explicitly approved.');
  }
  assertTrustedRedirect(successUrl, 'Success URL');
  assertTrustedRedirect(cancelUrl, 'Cancel URL');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userEmail)) {
    throw new Error('A verified account email is required for checkout.');
  }
  const currency = quote.currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Unsupported billing currency.');
  if (!Number.isSafeInteger(quote.totalCents) || quote.totalCents <= 0) {
    throw new Error('The credit quote total must be a positive integer in minor units.');
  }
  if (!Number.isSafeInteger(quote.quantity) || quote.quantity <= 0) {
    throw new Error('The credit quote quantity must be a positive integer.');
  }

  const { providerName, config } = getPaymentProviderConfig();
  const provider = createPaymentProvider(providerName, config);

  const { data: customer, error: customerError } = await adminClient
    .from('payment_customers')
    .select('provider_customer_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (customerError) throw customerError;

  let providerCustomerId: string;
  if (!customer) {
    const created = await provider.createCustomer(userEmail, { userId });
    providerCustomerId = created.customerId;
    const { error: customerInsertError } = await adminClient
      .from('payment_customers')
      .insert({ user_id: userId, provider_customer_id: providerCustomerId, provider: providerName });
    if (customerInsertError) throw customerInsertError;
  } else {
    providerCustomerId = customer.provider_customer_id;
  }

  const { checkoutUrl, sessionId } = await provider.createCheckoutSession({
    customerId: providerCustomerId,
    customerEmail: userEmail,
    priceId: `${quote.totalCents}:${currency}`,
    successUrl,
    cancelUrl,
    metadata: {
      userId,
      kind: 'credit_purchase',
      priceBookId: quote.priceBookId,
      pricingVersion: String(quote.pricingVersion),
      creditQuantity: String(quote.quantity),
    },
  });

  const { error: intentError } = await adminClient.from('credit_purchase_intents').insert({
    user_id: userId,
    amount_cents: quote.totalCents,
    currency,
    provider: providerName,
    provider_reference: sessionId,
    status: 'pending',
    price_book_id: quote.priceBookId,
    pricing_version: quote.pricingVersion,
    credit_quantity: quote.quantity,
    unit_price_cents: quote.unitPriceCents,
    credits_granted_cents: quote.quantity,
  });
  if (intentError) throw intentError;

  return { checkoutUrl, sessionId, quote };
}

/**
 * Process a webhook event from the payment provider.
 * Events are persisted for idempotency and duplicate protection.
 * Subscription state transitions are driven by verified webhook events only.
 */
export async function processWebhookEvent(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  provider: string,
  eventId: string,
  eventType: string,
  payload: unknown,
  signature: string,
  rawBody?: string,
) {
  // Get payment provider config for webhook signature verification
  const { providerName: webhookProviderName, config: webhookConfig } = getPaymentProviderConfig();
  if (provider !== webhookProviderName) throw new Error('Webhook provider does not match configured payment provider');
  const webhookProvider = createPaymentProvider(webhookProviderName, webhookConfig);

  // Verify webhook signature using provider-specific verification
  if (!webhookProvider.verifyWebhookSignature(rawBody ?? JSON.stringify(payload), signature)) {
    throw new Error('Invalid webhook signature');
  }

  // Check idempotency - skip already processed events
  const { data: existing, error: existingError } = await adminClient
    .from('webhook_events')
    .select('id, processed')
    .eq('provider', provider)
    .eq('event_id', eventId)
    .single();

  if (existingError && existingError.code !== 'PGRST116') throw existingError;

  if (existing?.processed) {
    return { processed: false, reason: 'Duplicate event already processed' };
  }

  // Persist the event once. A retry after a failed handler reuses the existing
  // unprocessed row instead of violating the provider/event_id uniqueness.
  let webhookEventId: string;
  if (existing?.id) {
    webhookEventId = existing.id;
    const { error: retryUpdateError } = await adminClient
      .from('webhook_events')
      .update({ event_type: eventType, payload: payload as any })
      .eq('id', webhookEventId);
    if (retryUpdateError) throw retryUpdateError;
  } else {
    const { data: webhookEvent, error: insertError } = await adminClient
      .from('webhook_events')
      .insert({
        provider,
        event_id: eventId,
        event_type: eventType,
        payload: payload as any,
        processed: false,
      })
      .select('id')
      .single();
    if (insertError) throw insertError;
    webhookEventId = webhookEvent.id;
  }

  // Process the event based on type
  switch (eventType) {
    case 'charge.success':
      await handleChargeSuccess(adminClient, webhookProvider, provider, payload as any);
      break;
    case 'refund.processed':
      await handleRefundProcessed(adminClient, payload as any);
      break;
    case 'subscription.update':
      await handleSubscriptionUpdated(adminClient, payload as any);
      break;
    case 'subscription.disable':
      await handleSubscriptionDeleted(adminClient, payload as any);
      break;
    case 'invoice.payment_failed':
      await handlePaymentFailed(adminClient, payload as any);
      break;
    case 'invoice.payment_success':
      await handlePaymentSucceeded(adminClient, payload as any);
      break;
    default:
      // Unknown event type, just acknowledge
      break;
  }

  // Mark as processed
  await adminClient
    .from('webhook_events')
    .update({ processed: true, processed_at: new Date().toISOString() })
    .eq('id', webhookEventId);

  return { processed: true, eventId };
}

async function handleChargeSuccess(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  paymentProvider: ReturnType<typeof createPaymentProvider>,
  provider: string,
  data: any,
) {
  const dataObj = data.data || data;
  const reference = typeof dataObj.reference === 'string' ? dataObj.reference : '';
  if (!reference) return;

  const { data: intent, error: intentError } = await adminClient
    .from('subscription_checkout_intents')
    .select('id, user_id, plan_id, billing_interval, amount_cents, currency, provider, status, expires_at')
    .eq('provider_reference', reference)
    .single();
  if (intentError && intentError.code !== 'PGRST116') throw intentError;

  if (!intent) {
    // Not a subscription checkout: a one-time credit purchase may own this
    // reference. Fulfillment is still driven by a verified transaction.
    await handleCreditPurchaseCharge(adminClient, paymentProvider, provider, dataObj, reference);
    return;
  }

  if (intent.status !== 'pending' || new Date(intent.expires_at).getTime() <= Date.now()) return;

  const amount = Number(dataObj.amount);
  const currency = typeof dataObj.currency === 'string' ? dataObj.currency.toUpperCase() : '';
  if (amount !== intent.amount_cents || currency !== intent.currency || intent.provider !== provider) {
    throw new Error('Payment amount or currency does not match the checkout offer');
  }

  let paidAt: string | null = null;
  if (provider === 'paystack') {
    if (!paymentProvider.verifyTransaction) throw new Error('Payment verification is unavailable');
    const verified = await paymentProvider.verifyTransaction(reference);
    if (verified.status !== 'success' || verified.reference !== reference || verified.amount !== intent.amount_cents || verified.currency.toUpperCase() !== intent.currency) {
      throw new Error('Payment provider verification did not confirm this checkout');
    }
    paidAt = verified.paidAt;
  }

  const subscriptionCode = dataObj.subscription?.subscription_code;
  if (provider === 'paystack' && typeof subscriptionCode !== 'string') {
    throw new Error('Verified Paystack payment is missing its recurring subscription reference');
  }
  const providerSubscriptionId = typeof subscriptionCode === 'string' ? subscriptionCode : reference;
  const periodStart = paidAt && Number.isFinite(new Date(paidAt).getTime()) ? new Date(paidAt) : new Date();
  const periodEnd = new Date(periodStart);
  if (intent.billing_interval === 'yearly') periodEnd.setUTCFullYear(periodEnd.getUTCFullYear() + 1);
  else if (intent.billing_interval === 'monthly') periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
  else periodEnd.setUTCDate(periodEnd.getUTCDate() + 7);

  const { data: currentSubscription, error: currentError } = await adminClient
    .from('subscriptions')
    .select('id')
    .eq('user_id', intent.user_id)
    .single();
  if (currentError && currentError.code !== 'PGRST116') throw currentError;

  let subscriptionId: string;
  if (currentSubscription) {
    const { data: updated, error } = await adminClient.from('subscriptions').update({
      plan_id: intent.plan_id,
      billing_interval: intent.billing_interval,
      status: 'active',
      current_period_start: periodStart.toISOString(),
      current_period_end: periodEnd.toISOString(),
      cancel_at_period_end: false,
      canceled_at: null,
      provider_subscription_id: providerSubscriptionId,
    }).eq('id', currentSubscription.id).select('id').single();
    if (error) throw error;
    subscriptionId = updated.id;
  } else {
    const { data: created, error } = await adminClient.from('subscriptions').insert({
      user_id: intent.user_id,
      plan_id: intent.plan_id,
      billing_interval: intent.billing_interval,
      status: 'active',
      current_period_start: periodStart.toISOString(),
      current_period_end: periodEnd.toISOString(),
      cancel_at_period_end: false,
      provider_subscription_id: providerSubscriptionId,
    }).select('id').single();
    if (error) throw error;
    subscriptionId = created.id;
  }

  const { data: customer } = await adminClient.from('payment_customers')
    .select('id')
    .eq('user_id', intent.user_id)
    .single();
  const { error: transactionError } = await adminClient.from('payment_transactions').insert({
    subscription_id: subscriptionId,
    customer_id: customer?.id ?? null,
    amount_cents: intent.amount_cents,
    currency: intent.currency,
    status: 'succeeded',
    provider_transaction_id: reference,
    payment_date: periodStart.toISOString(),
  });
  if (transactionError) throw transactionError;

  const { error: intentUpdateError } = await adminClient.from('subscription_checkout_intents')
    .update({ status: 'paid', paid_at: periodStart.toISOString() })
    .eq('id', intent.id)
    .eq('status', 'pending');
  if (intentUpdateError) throw intentUpdateError;
}

/**
 * Fulfill a verified one-time credit purchase.
 *
 * Order of operations is deliberate:
 *   1. locate the intent by provider reference;
 *   2. compare the webhook amount/currency with the stored quote;
 *   3. re-verify the transaction with Paystack;
 *   4. grant credits with an idempotency key derived from the intent id.
 *
 * Replaying the webhook can never double-grant because the ledger grant is
 * idempotent and the intent transition is conditional on `status = 'pending'`.
 */
async function handleCreditPurchaseCharge(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  paymentProvider: ReturnType<typeof createPaymentProvider>,
  provider: string,
  dataObj: any,
  reference: string,
) {
  const { data: intent, error: intentError } = await adminClient
    .from('credit_purchase_intents')
    .select('id, user_id, amount_cents, currency, provider, status, expires_at, credit_quantity, credits_granted_cents')
    .eq('provider_reference', reference)
    .maybeSingle();
  if (intentError) throw intentError;
  if (!intent) {
    // Unknown reference: acknowledge without creating a balance.
    return;
  }
  if (intent.status === 'paid') return;
  if (intent.status !== 'pending') return;
  if (new Date(intent.expires_at).getTime() <= Date.now()) {
    throw new Error('Credit checkout intent has expired');
  }

  const amount = Number(dataObj.amount);
  const currency = typeof dataObj.currency === 'string' ? dataObj.currency.toUpperCase() : '';
  if (amount !== Number(intent.amount_cents) || currency !== intent.currency || intent.provider !== provider) {
    throw new Error('Payment amount or currency does not match the credit quote');
  }

  let paidAt = new Date().toISOString();
  if (provider === 'paystack') {
    if (!paymentProvider.verifyTransaction) throw new Error('Payment verification is unavailable');
    const verified = await paymentProvider.verifyTransaction(reference);
    if (
      verified.status !== 'success' ||
      verified.reference !== reference ||
      verified.amount !== Number(intent.amount_cents) ||
      verified.currency.toUpperCase() !== intent.currency
    ) {
      throw new Error('Payment provider verification did not confirm this credit purchase');
    }
    if (verified.paidAt && Number.isFinite(Date.parse(verified.paidAt))) paidAt = verified.paidAt;
  }

  const quantity = Number(intent.credit_quantity ?? intent.credits_granted_cents ?? 0);
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new Error('Credit intent is missing its granted quantity');
  }

  const granted = await grantCreditsAtomic(adminClient, intent.user_id, quantity, {
    idempotencyKey: `credit_purchase:${intent.id}`,
    referenceType: 'credit_purchase',
    referenceId: intent.id,
    description: `Credit purchase ${reference}`,
  });
  if (!granted.ok) {
    throw new Error(granted.error ?? 'Credit grant failed');
  }

  const { error: updateError } = await adminClient
    .from('credit_purchase_intents')
    .update({ status: 'paid', paid_at: paidAt })
    .eq('id', intent.id)
    .eq('status', 'pending');
  if (updateError) throw updateError;
}

/**
 * Paystack `refund.processed`. Reverse a verified one-time credit purchase
 * exactly once. Subscription refunds require manual reconciliation for now.
 */
async function handleRefundProcessed(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  data: any,
) {
  const dataObj = data.data || data;
  const reference =
    (typeof dataObj.reference === 'string' && dataObj.reference) ||
    (typeof dataObj.transaction?.reference === 'string' && dataObj.transaction.reference) ||
    '';
  if (!reference) return;

  // Only credit purchases are reversed automatically.
  const { data: intent, error } = await adminClient
    .from('credit_purchase_intents')
    .select('id')
    .eq('provider_reference', reference)
    .maybeSingle();
  if (error) throw error;
  if (!intent) return;

  const refundKey = `credit_refund:${reference}:${dataObj.id ?? dataObj.refund_reference ?? reference}`;
  const result = await refundCreditPurchaseAtomic(adminClient, reference, {
    idempotencyKey: refundKey,
    description: `Paystack refund ${dataObj.id ?? reference}`,
  });
  if (!result.ok && result.error !== 'REFUND_RPC_UNAVAILABLE') {
    // Record the failure for reconciliation without double-reversing.
    await adminClient
      .from('credit_purchase_intents')
      .update({ provider_event_id: `refund_rejected:${result.error ?? 'unknown'}` })
      .eq('id', intent.id)
      .eq('status', 'paid');
    return;
  }
}

async function handleSubscriptionUpdated(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  data: any,
) {
  const dataObj = data.data || data;
  const subscriptionId = dataObj.subscription_code;
  const status = dataObj.status;

  await adminClient
    .from('subscriptions')
    .update({ status })
    .eq('provider_subscription_id', subscriptionId);
}

async function handleSubscriptionDeleted(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  data: any,
) {
  const dataObj = data.data || data;
  const subscriptionId = dataObj.subscription_code;

  await adminClient
    .from('subscriptions')
    .update({ status: 'canceled', cancel_at_period_end: true })
    .eq('provider_subscription_id', subscriptionId);
}

async function handlePaymentFailed(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  data: any,
) {
  const dataObj = data.data || data;
  const subscriptionId = dataObj.subscription;

  await adminClient
    .from('subscriptions')
    .update({ status: 'past_due' })
    .eq('provider_subscription_id', subscriptionId);
}

async function handlePaymentSucceeded(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  data: any,
) {
  const dataObj = data.data || data;
  const subscriptionId = dataObj.subscription;

  await adminClient
    .from('subscriptions')
    .update({ status: 'active' })
    .eq('provider_subscription_id', subscriptionId);
}

/**
 * List payment transactions for a customer (scoped to their own subscriptions).
 */
export async function listCustomerPayments(
  userClient: ReturnType<typeof getSupabaseUser>,
) {
  const { data: transactions, error } = await userClient
    .from('payment_transactions')
    .select(`
      id,
      subscription_id,
      amount_cents,
      currency,
      status,
      provider_transaction_id,
      payment_date,
      created_at
    `)
    .order('payment_date', { ascending: false })
    .limit(100);

  if (error) {
    return { ok: false, error: 'QUERY_ERROR' as const, transactions: [] as any[] };
  }

  return {
    ok: true,
    transactions: (transactions ?? []).map((t) => ({
      id: t.id,
      subscriptionId: t.subscription_id ?? undefined,
      amountCents: t.amount_cents,
      currency: t.currency,
      status: t.status,
      paymentDate: t.payment_date ?? t.created_at,
    })),
  };
}

/**
 * Statuses that still confer a paid entitlement before the current period ends.
 * Only these may be downgraded by a local pass: reconciliation must never
 * activate a subscription without a verified provider event.
 */
const RECONCILIABLE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'grace_period', 'past_due']);

/**
 * Reconciliation: apply a conservative local consistency pass to subscriptions.
 *
 * The Paystack adapter has no "list subscriptions" API, so there is no verified
 * provider state to compare against here. This pass only revokes entitlements
 * that have already expired locally (the billing period has ended); it never
 * grants or restores access from unverified data. Updates are scoped by id,
 * user and current status, which makes the pass idempotent and prevents one
 * user's row from changing another user's subscription.
 *
 * `actorUserId`, when supplied by an authenticated admin caller, records an
 * audit event. Background callers have no actor and must not fabricate one,
 * since admin_audit_events.admin_user_id references a real profile.
 */
export async function reconcileSubscriptions(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  actorUserId?: string,
) {
  const { data: subscriptions, error } = await adminClient
    .from('subscriptions')
    .select('id, user_id, provider_subscription_id, status, current_period_end, cancel_at_period_end, canceled_at');

  if (error) throw error;

  const now = new Date();
  let expired = 0;
  let auditError: string | undefined;
  const reconciledSubscriptions: Array<{
    id: string;
    providerSubscriptionId: string | null;
    status: string;
  }> = [];

  for (const sub of subscriptions ?? []) {
    let status: string = sub.status;
    const periodEnd = typeof sub.current_period_end === 'string' ? Date.parse(sub.current_period_end) : NaN;

    if (
      Number.isFinite(periodEnd) &&
      periodEnd <= now.getTime() &&
      RECONCILIABLE_SUBSCRIPTION_STATUSES.has(sub.status)
    ) {
      const { error: updateError } = await adminClient
        .from('subscriptions')
        .update({
          status: 'canceled',
          cancel_at_period_end: true,
          ...(sub.canceled_at ? {} : { canceled_at: now.toISOString() }),
        })
        .eq('id', sub.id)
        .eq('user_id', sub.user_id)
        .eq('status', sub.status);
      if (updateError) throw updateError;

      status = 'canceled';
      expired++;
    }

    reconciledSubscriptions.push({
      id: sub.id,
      providerSubscriptionId: sub.provider_subscription_id,
      status,
    });
  }

  if (actorUserId) {
    const { error: auditInsertError } = await adminClient.from('admin_audit_events').insert({
      admin_user_id: actorUserId,
      action: 'subscription_reconciliation',
      target_type: 'subscription',
      metadata: { expired, reconciled: reconciledSubscriptions.length },
    });
    if (auditInsertError) auditError = auditInsertError.message;
  }

  return {
    reconciled: reconciledSubscriptions.length,
    expired,
    subscriptions: reconciledSubscriptions,
    ...(auditError ? { auditError } : {}),
  };
}
