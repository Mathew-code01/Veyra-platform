/**
 * Admin price book and commercial configuration service.
 *
 * Provides server-side management of:
 *   - Credit price books (tiers, presets, regional availability)
 *   - Subscription plans with usage allowances
 *   - Exchange rate provider configuration
 *   - Audit trail for all commercial changes
 *
 * All mutations are authenticated, authorized (billing/admin role), and audited.
 * No raw secrets or payment-provider credentials are ever returned.
 */

import { getSupabaseAdmin } from '../../integrations/supabase/client.js';

/**
 * Supported actions for audit trail.
 */
type PricingAuditAction =
  | 'price_book_created'
  | 'price_book_updated'
  | 'price_book_published'
  | 'price_book_archived'
  | 'plan_price_updated'
  | 'plan_allowance_updated'
  | 'plan_region_updated'
  | 'tier_created'
  | 'tier_updated'
  | 'tier_deleted'
  | 'preset_created'
  | 'preset_updated'
  | 'preset_deleted'
  | 'exchange_rate_provider_updated'
  | 'refund_processed'
  | 'reversal_processed';

type PriceBookInput = {
  region: string;
  currency: string;
  name: string;
  baseUnitPriceCents: number;
  minQuantity: number;
  maxQuantity: number | null;
  quantityStep: number;
  tiers: Array<{
    minQuantity: number;
    maxQuantity?: number | null | undefined;
    unitDiscountBps: number;
    label?: string;
  }>;
  presets: Array<{
    quantity: number;
    label?: string;
    isFeatured?: boolean;
    sortOrder?: number;
  }>;
  effectiveAt?: string;
  expiresAt?: string;
};

type PriceBookUpdateInput = Partial<{
  name: string;
  isActive: boolean;
  baseUnitPriceCents: number;
  minQuantity: number;
  maxQuantity: number;
  quantityStep: number;
  effectiveAt: string | null;
  expiresAt: string | null;
}>;

type PlanAllowanceInput = {
  planId: string;
  maxSessionSeconds?: number | null;
  includedUsageSeconds?: number | null;
  modelUsageMultipliers?: Record<string, number> | null;
  creditsPurchasable?: boolean;
  regionRestricted?: boolean;
  availableRegions?: string[] | null;
};

type PlanPriceInput = {
  planId: string;
  billingInterval: 'weekly' | 'monthly' | 'yearly';
  priceCents: number;
  currency: string;
  providerPriceId?: string | null;
  isActive?: boolean;
};

/**
 * Record an admin pricing audit event.
 */
async function recordPricingAudit(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  adminUserId: string,
  action: PricingAuditAction,
  targetType: string,
  targetId: string,
  options: {
    region?: string;
    currency?: string;
    previousValue?: unknown;
    newValue?: unknown;
    reason?: string;
  } = {},
) {
  await adminClient.from('admin_pricing_audit').insert({
    admin_user_id: adminUserId,
    action,
    target_type: targetType,
    target_id: targetId,
    region: options.region ?? null,
    currency: options.currency ?? null,
    previous_value: options.previousValue ?? null,
    new_value: options.newValue ?? null,
    reason: options.reason ?? null,
  });
}

/**
 * Create a new credit price book. Draft by default (not active).
 */
export async function createPriceBook(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  adminUserId: string,
  input: PriceBookInput,
) {
  const { data: book, error } = await adminClient
    .from('credit_price_books')
    .insert({
      region: input.region.toUpperCase(),
      currency: input.currency.toUpperCase(),
      name: input.name ?? 'Credit package pricing',
      version: 1,
      base_unit_price_cents: input.baseUnitPriceCents,
      min_quantity: input.minQuantity,
      max_quantity: input.maxQuantity,
      quantity_step: input.quantityStep,
      is_active: false,
      effective_at: input.effectiveAt ?? null,
      expires_at: input.expiresAt ?? null,
    })
    .select('id, version')
    .single();

  if (error) throw error;

  // Insert tiers
  if (input.tiers.length > 0) {
    const tierRows = input.tiers.map((tier) => ({
      price_book_id: book.id,
      min_quantity: tier.minQuantity,
      max_quantity: tier.maxQuantity ?? null,
      unit_discount_bps: tier.unitDiscountBps,
      label: tier.label ?? null,
    }));
    const { error: tierError } = await adminClient
      .from('credit_price_tiers')
      .insert(tierRows);
    if (tierError) throw tierError;
  }

  // Insert presets
  if (input.presets.length > 0) {
    const presetRows = input.presets.map((preset, index) => ({
      price_book_id: book.id,
      quantity: preset.quantity,
      label: preset.label ?? null,
      is_featured: preset.isFeatured ?? false,
      sort_order: preset.sortOrder ?? index,
    }));
    const { error: presetError } = await adminClient
      .from('credit_package_presets')
      .insert(presetRows);
    if (presetError) throw presetError;
  }

  await recordPricingAudit(adminClient, adminUserId, 'price_book_created', 'price_book', book.id, {
    region: input.region,
    currency: input.currency,
    newValue: input,
    reason: input.effectiveAt ? `Effective from ${input.effectiveAt}` : undefined,
  });

  return { priceBookId: book.id, version: book.version, isActive: false };
}

/**
 * Publish (activate) a price book. Deactivates any other active book for the
 * same region/currency.
 */
export async function publishPriceBook(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  adminUserId: string,
  priceBookId: string,
) {
  // Deactivate any other active book for the same region/currency
  const { data: book, error: bookError } = await adminClient
    .from('credit_price_books')
    .select('id, region, currency, is_active')
    .eq('id', priceBookId)
    .single();

  if (bookError || !book) throw new Error('Price book not found');

  if (book.region && book.currency) {
    await adminClient
      .from('credit_price_books')
      .update({ is_active: false })
      .eq('region', book.region)
      .eq('currency', book.currency)
      .eq('is_active', true)
      .neq('id', priceBookId);
  }

  const { data: updated, error } = await adminClient
    .from('credit_price_books')
    .update({ is_active: true, updated_at: new Date().toISOString() })
    .eq('id', priceBookId)
    .select('id, region, currency, version, is_active')
    .single();

  if (error) throw error;

  await recordPricingAudit(adminClient, adminUserId, 'price_book_published', 'price_book', priceBookId, {
    region: book.region,
    currency: book.currency,
    reason: 'Price book published and activated',
  });

  return { priceBookId: updated.id, version: updated.version, isActive: updated.is_active };
}

/**
 * Archive (deactivate) a price book.
 */
export async function archivePriceBook(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  adminUserId: string,
  priceBookId: string,
) {
  const { data: book, error: bookError } = await adminClient
    .from('credit_price_books')
    .select('region, currency')
    .eq('id', priceBookId)
    .single();

  if (bookError || !book) throw new Error('Price book not found');

  const { error } = await adminClient
    .from('credit_price_books')
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq('id', priceBookId);

  if (error) throw error;

  await recordPricingAudit(adminClient, adminUserId, 'price_book_archived', 'price_book', priceBookId, {
    region: book.region,
    currency: book.currency,
    reason: 'Price book archived and deactivated',
  });

  return { priceBookId, isActive: false };
}

/**
 * Update a price book's top-level fields.
 */
export async function updatePriceBook(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  adminUserId: string,
  priceBookId: string,
  input: PriceBookUpdateInput,
) {
  const updates: Record<string, unknown> = {};
  if (input.name !== undefined) updates.name = input.name;
  if (input.isActive !== undefined) updates.is_active = input.isActive;
  if (input.baseUnitPriceCents !== undefined) updates.base_unit_price_cents = input.baseUnitPriceCents;
  if (input.minQuantity !== undefined) updates.min_quantity = input.minQuantity;
  if (input.maxQuantity !== undefined) updates.max_quantity = input.maxQuantity;
  if (input.quantityStep !== undefined) updates.quantity_step = input.quantityStep;
  if (input.effectiveAt !== undefined) updates.effective_at = input.effectiveAt;
  if (input.expiresAt !== undefined) updates.expires_at = input.expiresAt;
  updates.updated_at = new Date().toISOString();

  const { data: previous } = await adminClient
    .from('credit_price_books')
    .select('*')
    .eq('id', priceBookId)
    .single();

  const { error } = await adminClient
    .from('credit_price_books')
    .update(updates)
    .eq('id', priceBookId)
    .select()
    .single();

  if (error) throw error;

  await recordPricingAudit(adminClient, adminUserId, 'price_book_updated', 'price_book', priceBookId, {
    previousValue: previous,
    newValue: input,
    reason: input.isActive === true ? 'Price book updated and activated' : 'Price book updated',
  });

  return { priceBookId, updated: true };
}

/**
 * Update a subscription plan's usage allowances and regional availability.
 */
export async function updatePlanAllowance(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  adminUserId: string,
  input: PlanAllowanceInput,
) {
  const updates: Record<string, unknown> = {};
  if (input.maxSessionSeconds !== undefined) updates.max_session_seconds = input.maxSessionSeconds;
  if (input.includedUsageSeconds !== undefined) updates.included_usage_seconds = input.includedUsageSeconds;
  if (input.modelUsageMultipliers !== undefined) updates.model_usage_multipliers = input.modelUsageMultipliers;
  if (input.creditsPurchasable !== undefined) updates.credits_purchasable = input.creditsPurchasable;
  if (input.regionRestricted !== undefined) updates.region_restricted = input.regionRestricted;
  if (input.availableRegions !== undefined) updates.available_regions = input.availableRegions;
  updates.updated_at = new Date().toISOString();

  const { data: previous } = await adminClient
    .from('plans')
    .select('*')
    .eq('id', input.planId)
    .single();

  const { data: updated, error } = await adminClient
    .from('plans')
    .update(updates)
    .eq('id', input.planId)
    .select()
    .single();

  if (error) throw error;

  await recordPricingAudit(adminClient, adminUserId, 'plan_allowance_updated', 'plan', input.planId, {
    previousValue: previous,
    newValue: input,
    reason: 'Plan usage allowance and regional availability updated',
  });

  return { planId: updated.id, updated: true };
}

/**
 * Update or create a plan price for a specific billing interval and currency.
 */
export async function updatePlanPrice(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  adminUserId: string,
  input: PlanPriceInput,
) {
  const { data: plan } = await adminClient
    .from('plans')
    .select('id, family, currency')
    .eq('id', input.planId)
    .eq('family', 'cloud')
    .single();

  if (!plan) throw new Error('Cloud plan not found');

  const existingPrice = await adminClient
    .from('plan_prices')
    .select('id, price_cents, currency, billing_interval, is_active, provider_price_id')
    .eq('plan_id', input.planId)
    .eq('billing_interval', input.billingInterval)
    .eq('currency', input.currency)
    .maybeSingle();

  const previousValue = existingPrice.data ?? null;

  let result;
  if (existingPrice.data) {
    const { data, error } = await adminClient
      .from('plan_prices')
      .update({
        price_cents: input.priceCents,
        currency: input.currency,
        provider_price_id: input.providerPriceId ?? null,
        is_active: input.isActive ?? true,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existingPrice.data.id)
      .select()
      .single();
    if (error) throw error;
    result = data;
  } else {
    const { data, error } = await adminClient
      .from('plan_prices')
      .insert({
        plan_id: input.planId,
        billing_interval: input.billingInterval,
        price_cents: input.priceCents,
        currency: input.currency,
        provider_price_id: input.providerPriceId ?? null,
        is_active: input.isActive ?? true,
      })
      .select()
      .single();
    if (error) throw error;
    result = data;
  }

  await recordPricingAudit(adminClient, adminUserId, 'plan_price_updated', 'plan_price', result.id, {
    region: plan.currency,
    currency: input.currency,
    previousValue,
    newValue: input,
    reason: `Plan price updated for ${input.billingInterval} ${input.currency}`,
  });

  return { priceId: result.id, priceCents: result.price_cents, currency: result.currency };
}

/**
 * List all price books with their tiers and presets (admin view, includes drafts).
 */
export async function listPriceBooks(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
) {
  const { data: books, error } = await adminClient
    .from('credit_price_books')
    .select(`
      id,
      region,
      currency,
      version,
      base_unit_price_cents,
      min_quantity,
      max_quantity,
      quantity_step,
      is_active,
      created_at,
      updated_at,
      credit_price_tiers (
        id,
        min_quantity,
        max_quantity,
        unit_discount_bps,
        label
      ),
      credit_package_presets (
        id,
        quantity,
        label,
        is_featured,
        sort_order
      )
    `)
    .order('region', { ascending: true })
    .order('currency', { ascending: true })
    .order('version', { ascending: false });

  if (error) throw error;

  return { priceBooks: books ?? [] };
}

/**
 * Get admin audit trail for pricing changes.
 */
export async function listPricingAudit(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  options: {
    limit?: number;
    offset?: number;
    adminUserId?: string;
    targetType?: string;
    action?: PricingAuditAction;
  } = {},
) {
  let query = adminClient
    .from('admin_pricing_audit')
    .select(`
      id,
      admin_user_id,
      action,
      target_type,
      target_id,
      region,
      currency,
      previous_value,
      new_value,
      reason,
      created_at
    `)
    .order('created_at', { ascending: false });

  if (options.adminUserId) {
    query = query.eq('admin_user_id', options.adminUserId);
  }
  if (options.targetType) {
    query = query.eq('target_type', options.targetType);
  }
  if (options.action) {
    query = query.eq('action', options.action);
  }

  const { data, error } = await query
    .range(options.offset ?? 0, (options.offset ?? 0) + (options.limit ?? 50) - 1);

  if (error) throw error;

  return { auditEvents: data ?? [], count: data?.length ?? 0 };
}

/**
 * Store an exchange rate in the history table for audit and fallback.
 */
export async function storeExchangeRate(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  adminUserId: string | null,
  baseCurrency: string,
  targetCurrency: string,
  rate: number,
  source: string,
  expiresInHours: number = 24,
) {
  const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000).toISOString();

  const { data, error } = await adminClient
    .from('exchange_rate_history')
    .upsert(
      {
        base_currency: baseCurrency.toUpperCase(),
        target_currency: targetCurrency.toUpperCase(),
        rate,
        source,
        fetched_at: new Date().toISOString(),
        expires_at: expiresAt,
      },
      { onConflict: 'base_currency, target_currency, source' },
    )
    .select()
    .single();

  if (error) throw error;

  if (adminUserId) {
    await recordPricingAudit(adminClient, adminUserId, 'exchange_rate_provider_updated', 'exchange_rate', `${baseCurrency}:${targetCurrency}`, {
      currency: targetCurrency,
      newValue: { rate, source, expiresAt },
      reason: 'Exchange rate stored from provider',
    });
  }

  return { id: data.id, baseCurrency: data.base_currency, targetCurrency: data.target_currency, rate: Number(data.rate), source: data.source };
}

/**
 * Get the most recent non-expired exchange rate from history.
 */
export async function getStoredExchangeRate(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  baseCurrency: string,
  targetCurrency: string,
) {
  const { data, error } = await adminClient
    .from('exchange_rate_history')
    .select('rate, source, fetched_at, expires_at')
    .eq('base_currency', baseCurrency.toUpperCase())
    .eq('target_currency', targetCurrency.toUpperCase())
    .gt('expires_at', new Date().toISOString())
    .order('fetched_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  return {
    rate: Number(data.rate),
    source: data.source,
    fetchedAt: data.fetched_at,
    expiresAt: data.expires_at,
    isExpired: new Date(data.expires_at) < new Date(),
  };
}
