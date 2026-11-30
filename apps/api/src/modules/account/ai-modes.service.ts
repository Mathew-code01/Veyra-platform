import type { getSupabaseAdmin } from '../../integrations/supabase/client.js';

export type AccountAiModes = {
  subscription: boolean;
  credits: boolean;
  byok: boolean;
  local: boolean;
};

export function validateAccountAiModes(
  modes: AccountAiModes,
  activeSubscription: boolean,
): { valid: true } | { valid: false; code: 'SUBSCRIPTION_MODE_CONFLICT' | 'TOO_MANY_MODES' | 'SUBSCRIPTION_NOT_ACTIVE'; message: string } {
  if (modes.subscription && (!activeSubscription || modes.credits || modes.byok || modes.local)) {
    return {
      valid: false,
      code: activeSubscription ? 'SUBSCRIPTION_MODE_CONFLICT' : 'SUBSCRIPTION_NOT_ACTIVE',
      message: activeSubscription
        ? 'Subscription mode stands alone. Replace Credits, BYOK, or Local mode before enabling it.'
        : 'Subscription mode requires an active or trialing subscription.',
    };
  }

  const nonSubscriptionCount = Number(modes.credits) + Number(modes.byok) + Number(modes.local);
  if (nonSubscriptionCount > 2) {
    return {
      valid: false,
      code: 'TOO_MANY_MODES',
      message: 'Choose at most two options: Credits, BYOK, or Local AI.',
    };
  }

  return { valid: true };
}

export async function getAccountAiModes(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
) {
  const [{ data, error }, { data: subscription, error: subscriptionError }] = await Promise.all([
    adminClient
      .from('account_ai_modes')
      .select('subscription_enabled, credits_enabled, byok_enabled, local_enabled')
      .eq('user_id', userId)
      .maybeSingle(),
    adminClient
      .from('subscriptions')
      .select('status, current_period_end')
      .eq('user_id', userId)
      .in('status', ['active', 'trialing', 'grace_period'])
      .maybeSingle(),
  ]);

  if (error) throw error;
  if (subscriptionError) throw subscriptionError;

  // An expired period must not leave Subscription mode implicitly enabled. The
  // account falls back to the modes the user explicitly selected, and the next
  // write requires a fresh selection.
  const periodValid = !subscription?.current_period_end ||
    new Date(subscription.current_period_end).getTime() > Date.now();
  const subscriptionActive = Boolean(subscription) && periodValid;

  return {
    subscription: subscriptionActive && (data?.subscription_enabled ?? false),
    credits: data?.credits_enabled ?? false,
    byok: data?.byok_enabled ?? false,
    local: data?.local_enabled ?? false,
  };
}

export async function updateAccountAiModes(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
  modes: AccountAiModes,
) {
  const { data: subscription, error: subscriptionError } = await adminClient
    .from('subscriptions')
    .select('status, current_period_end')
    .eq('user_id', userId)
    .in('status', ['active', 'trialing', 'grace_period'])
    .maybeSingle();

  if (subscriptionError) throw subscriptionError;

  const periodValid = !subscription?.current_period_end ||
    new Date(subscription.current_period_end).getTime() > Date.now();
  const validation = validateAccountAiModes(modes, Boolean(subscription) && periodValid);
  if (!validation.valid) {
    return { ok: false as const, conflict: validation };
  }

  const { data, error } = await adminClient
    .from('account_ai_modes')
    .upsert({
      user_id: userId,
      subscription_enabled: modes.subscription,
      credits_enabled: modes.credits,
      byok_enabled: modes.byok,
      local_enabled: modes.local,
    })
    .select('subscription_enabled, credits_enabled, byok_enabled, local_enabled')
    .single();

  if (error) throw error;

  return {
    ok: true as const,
    modes: {
      subscription: data.subscription_enabled,
      credits: data.credits_enabled,
      byok: data.byok_enabled,
      local: data.local_enabled,
    },
  };
}
