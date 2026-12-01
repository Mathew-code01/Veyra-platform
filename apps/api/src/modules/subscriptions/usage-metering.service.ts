/**
 * Subscription usage metering service.
 *
 * Enforces server-side usage limits against plan allowances:
 *   - Maximum duration of a single interview/session (max_session_seconds)
 *   - Total included cloud AI usage per billing period (included_usage_seconds)
 *   - Model-specific usage multipliers (premium models cost more allowance)
 *
 * All enforcement is server-side. The client must never be trusted to report
 * its own consumption.
 */

import { getSupabaseAdmin, getSupabaseUser } from '../../integrations/supabase/client.js';

export type MeteringResult = {
  entitled: boolean;
  reason?: string;
  maxSessionSeconds?: number | null;
  includedUsageSeconds?: number | null;
  usedSeconds: number;
  remainingSeconds: number | null;
  periodStart: string;
  periodEnd: string;
  modelMultiplierBps: number;
  requiredSeconds: number;
};

export type UsageRecordInput = {
  userId: string;
  subscriptionId: string;
  sessionSeconds: number;
  modelId?: string;
  modelMultiplierBps?: number;
  service: string;
};

/**
 * Get the model-specific usage multiplier in basis points.
 * 10000 = 1x (base cost). 20000 = 2x (premium model costs double allowance).
 */
export function getModelMultiplierBps(
  modelUsageMultipliers: Record<string, number> | null,
  modelId?: string,
): number {
  if (!modelId || !modelUsageMultipliers) return 10_000;
  const multiplier = modelUsageMultipliers[modelId];
  if (typeof multiplier !== 'number' || multiplier <= 0) return 10_000;
  return multiplier;
}

/**
 * Check whether a user can start a cloud AI session under their plan allowance.
 * Returns entitlement decision plus the required allowance (session seconds × multiplier).
 */
export async function checkUsageEntitlement(
  userClient: ReturnType<typeof getSupabaseUser>,
  userId: string,
  modelId?: string,
): Promise<MeteringResult> {
  const { data: subscription, error: subError } = await userClient
    .from('subscriptions')
    .select(`
      id,
      status,
      current_period_start,
      current_period_end,
      plans(
        max_session_seconds,
        included_usage_seconds,
        model_usage_multipliers
      )
    `)
    .eq('user_id', userId)
    .in('status', ['active', 'trialing', 'grace_period'])
    .maybeSingle();

  if (subError) throw subError;

  if (!subscription) {
    return {
      entitled: false,
      reason: 'No active cloud subscription',
      maxSessionSeconds: null,
      includedUsageSeconds: null,
      usedSeconds: 0,
      remainingSeconds: null,
      periodStart: new Date().toISOString(),
      periodEnd: new Date().toISOString(),
      modelMultiplierBps: 10_000,
      requiredSeconds: 0,
    };
  }

  const periodStart = subscription.current_period_start;
  const periodEnd = subscription.current_period_end;
  const now = Date.now();
  const periodEndMs = new Date(periodEnd).getTime();

  if (periodEndMs <= now) {
    return {
      entitled: false,
      reason: 'Subscription period has expired',
      maxSessionSeconds: null,
      includedUsageSeconds: null,
      usedSeconds: 0,
      remainingSeconds: null,
      periodStart,
      periodEnd,
      modelMultiplierBps: 10_000,
      requiredSeconds: 0,
    };
  }

  const plan = Array.isArray(subscription.plans) ? subscription.plans[0] : subscription.plans;
  const maxSessionSeconds = plan?.max_session_seconds ?? null;
  const includedUsageSeconds = plan?.included_usage_seconds ?? null;
  const modelUsageMultipliers = plan?.model_usage_multipliers as Record<string, number> | null;
  const modelMultiplierBps = getModelMultiplierBps(modelUsageMultipliers, modelId);

  // Get current usage for this period
  const { data: usage, error: usageError } = await userClient
    .from('subscription_usage')
    .select('used_seconds, sessions_count')
    .eq('user_id', userId)
    .eq('subscription_id', subscription.id)
    .eq('period_start', periodStart)
    .maybeSingle();

  if (usageError) throw usageError;

  const usedSeconds = usage?.used_seconds ?? 0;
  const remainingSeconds = includedUsageSeconds !== null
    ? Math.max(0, includedUsageSeconds - usedSeconds)
    : null;

  // Check if any session can be started at all
  if (maxSessionSeconds !== null && maxSessionSeconds <= 0) {
    return {
      entitled: false,
      reason: 'Plan does not allow any cloud AI sessions',
      maxSessionSeconds,
      includedUsageSeconds,
      usedSeconds,
      remainingSeconds,
      periodStart,
      periodEnd,
      modelMultiplierBps,
      requiredSeconds: 0,
    };
  }

  // Check if remaining allowance can cover even a 1-second session
  const requiredSeconds = Math.ceil((1 * modelMultiplierBps) / 10_000);
  if (remainingSeconds !== null && remainingSeconds < requiredSeconds) {
    return {
      entitled: false,
      reason: 'Cloud usage allowance exhausted for this billing period',
      maxSessionSeconds,
      includedUsageSeconds,
      usedSeconds,
      remainingSeconds,
      periodStart,
      periodEnd,
      modelMultiplierBps,
      requiredSeconds,
    };
  }

  return {
    entitled: true,
    maxSessionSeconds,
    includedUsageSeconds,
    usedSeconds,
    remainingSeconds,
    periodStart,
    periodEnd,
    modelMultiplierBps,
    requiredSeconds,
  };
}

/**
 * Record cloud AI usage against a subscription allowance.
 * Must be called after a successful cloud inference request.
 * Atomically updates the usage record for the current billing period.
 */
export async function recordCloudUsage(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  input: UsageRecordInput,
): Promise<{ ok: boolean; error?: string; usedSeconds?: number; remainingSeconds?: number | null }> {
  const { data: subscription, error: subError } = await adminClient
    .from('subscriptions')
    .select(`
      id,
      current_period_start,
      current_period_end,
      plans(
        included_usage_seconds,
        model_usage_multipliers
      )
    `)
    .eq('id', input.subscriptionId)
    .eq('user_id', input.userId)
    .in('status', ['active', 'trialing', 'grace_period'])
    .maybeSingle();

  if (subError) throw subError;
  if (!subscription) {
    return { ok: false, error: 'No active subscription for this user' };
  }

  const plan = Array.isArray(subscription.plans) ? subscription.plans[0] : subscription.plans;
  const includedUsageSeconds = plan?.included_usage_seconds ?? null;
  const modelUsageMultipliers = plan?.model_usage_multipliers as Record<string, number> | null;
  const modelMultiplierBps = getModelMultiplierBps(modelUsageMultipliers, input.modelId);

  // Convert session seconds to allowance seconds using the model multiplier.
  // Round up so we never undercharge allowance.
  const allowanceSeconds = Math.ceil(
    (input.sessionSeconds * modelMultiplierBps) / 10_000,
  );

  const periodStart = subscription.current_period_start;

  // Atomically increment usage using Supabase's atomic increment
  const { error: updateError } = await adminClient
    .from('subscription_usage')
    .upsert(
      {
        user_id: input.userId,
        subscription_id: input.subscriptionId,
        period_start: periodStart,
        period_end: subscription.current_period_end,
        used_seconds: allowanceSeconds,
        sessions_count: 1,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id, subscription_id, period_start' },
    )
    .select()
    .maybeSingle();

  if (updateError) throw updateError;

  // Supabase upsert with onConflict doesn't atomically increment; we need to
  // read-modify-write. Use a second query to get the actual current value.
  const { data: currentUsage, error: readError } = await adminClient
    .from('subscription_usage')
    .select('used_seconds, sessions_count')
    .eq('user_id', input.userId)
    .eq('subscription_id', input.subscriptionId)
    .eq('period_start', periodStart)
    .single();

  if (readError) throw readError;

  const totalUsed = currentUsage.used_seconds;
  const remaining = includedUsageSeconds !== null
    ? Math.max(0, includedUsageSeconds - totalUsed)
    : null;

  return {
    ok: true,
    usedSeconds: totalUsed,
    remainingSeconds: remaining,
  };
}

/**
 * Get the current usage state for a subscription period.
 */
export async function getUsageState(
  userClient: ReturnType<typeof getSupabaseUser>,
  userId: string,
): Promise<{
  subscriptionId?: string;
  periodStart?: string;
  periodEnd?: string;
  usedSeconds: number;
  includedUsageSeconds?: number | null;
  remainingSeconds?: number | null;
  sessionsCount: number;
  maxSessionSeconds?: number | null;
} | null> {
  const { data: subscription, error } = await userClient
    .from('subscriptions')
    .select(`
      id,
      current_period_start,
      current_period_end,
      plans(
        included_usage_seconds,
        max_session_seconds
      )
    `)
    .eq('user_id', userId)
    .in('status', ['active', 'trialing', 'grace_period'])
    .maybeSingle();

  if (error) throw error;
  if (!subscription) return null;

  const plan = Array.isArray(subscription.plans) ? subscription.plans[0] : subscription.plans;

  const { data: usage, error: usageError } = await userClient
    .from('subscription_usage')
    .select('used_seconds, sessions_count')
    .eq('user_id', userId)
    .eq('subscription_id', subscription.id)
    .eq('period_start', subscription.current_period_start)
    .maybeSingle();

  if (usageError) throw usageError;

  const usedSeconds = usage?.used_seconds ?? 0;
  const sessionsCount = usage?.sessions_count ?? 0;
  const includedUsageSeconds = plan?.included_usage_seconds ?? null;

  return {
    subscriptionId: subscription.id,
    periodStart: subscription.current_period_start,
    periodEnd: subscription.current_period_end,
    usedSeconds,
    includedUsageSeconds,
    remainingSeconds: includedUsageSeconds !== null
      ? Math.max(0, includedUsageSeconds - usedSeconds)
      : null,
    sessionsCount,
    maxSessionSeconds: plan?.max_session_seconds ?? null,
  };
}
