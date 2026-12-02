/**
 * Verified exchange-rate lookup for display-only currency conversion.
 *
 * Source: exchangerate-api.com open endpoint (open.er-api.com), which returns
 * a provider identifier, a last-update timestamp and the full rate table.
 * Every rate is validated before use: successful result, expected base,
 * positive finite value, and a plausible timestamp. Failures never fall back
 * to a hardcoded number and never produce a zero rate.
 *
 * Stale policy: when a live request fails, the last verified stored rate may
 * be returned with `isStale: true` and its original timestamp. Callers must
 * show that timestamp and must never use a rate to rewrite a checkout amount.
 */

import { getSupabaseAdmin } from '../../integrations/supabase/client.js';
import {
  getStoredExchangeRate,
  storeExchangeRate,
} from '../admin/price-book.service.js';

const ER_API_BASE = 'https://open.er-api.com/v6/latest';
const REQUEST_TIMEOUT_MS = 6_000;
const MAX_FUTURE_SKEW_SECONDS = 300;
const DEFAULT_TTL_HOURS = 24;
export const VERIFIED_RATE_SOURCE = 'exchangerate-api.com';

export type VerifiedRate = {
  baseCurrency: string;
  targetCurrency: string;
  rate: number;
  source: string;
  rateTimestamp: string;
  fetchedAt: string;
  expiresAt: string;
  isStale: boolean;
  isSupportedPair: boolean;
};

type ProviderPayload = {
  result?: unknown;
  provider?: unknown;
  base_code?: unknown;
  time_last_update_unix?: unknown;
  rates?: unknown;
};

/**
 * Fetch and strictly validate a rate from the provider. Returns null on any
 * invalid or unavailable response. `fetchImpl` is injectable for tests.
 */
export async function fetchVerifiedRate(
  baseCurrency: string,
  targetCurrency: string,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<Omit<VerifiedRate, 'isStale' | 'expiresAt' | 'isSupportedPair'> | null> {
  const base = baseCurrency.toUpperCase();
  const target = targetCurrency.toUpperCase();
  if (base === target) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchImpl(`${ER_API_BASE}/${encodeURIComponent(base)}`, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) return null;

    const payload = (await response.json()) as ProviderPayload;
    if (payload.result !== 'success' || payload.base_code !== base) return null;

    const updatedUnix = payload.time_last_update_unix;
    if (typeof updatedUnix !== 'number' || !Number.isFinite(updatedUnix) || updatedUnix <= 0) return null;
    // Reject a timestamp from the future beyond a small clock-skew allowance.
    if (updatedUnix * 1000 > nowMs + MAX_FUTURE_SKEW_SECONDS * 1000) return null;

    const rates = payload.rates as Record<string, unknown> | undefined;
    if (!rates || typeof rates !== 'object') return null;
    const raw = rates[target];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;

    const rateTimestamp = new Date(updatedUnix * 1000).toISOString();
    return {
      baseCurrency: base,
      targetCurrency: target,
      rate: raw,
      source: VERIFIED_RATE_SOURCE,
      rateTimestamp,
      fetchedAt: new Date(nowMs).toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Fetch the full validated rate table for a base currency (one provider call).
 * Used by the public /latest endpoint so every displayed rate is verified.
 */
export async function fetchVerifiedRates(
  baseCurrency: string,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<{ rates: Record<string, number>; rateTimestamp: string; source: string } | null> {
  const base = baseCurrency.toUpperCase();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchImpl(`${ER_API_BASE}/${encodeURIComponent(base)}`, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) return null;
    const payload = (await response.json()) as ProviderPayload;
    if (payload.result !== 'success' || payload.base_code !== base) return null;
    const updatedUnix = payload.time_last_update_unix;
    if (typeof updatedUnix !== 'number' || !Number.isFinite(updatedUnix) || updatedUnix <= 0) return null;
    if (updatedUnix * 1000 > nowMs + MAX_FUTURE_SKEW_SECONDS * 1000) return null;
    const rawRates = payload.rates as Record<string, unknown> | undefined;
    if (!rawRates || typeof rawRates !== 'object') return null;
    const rates: Record<string, number> = {};
    for (const [code, value] of Object.entries(rawRates)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) rates[code] = value;
    }
    if (!rates[base] || rates[base] !== 1) rates[base] = 1;
    return { rates, rateTimestamp: new Date(updatedUnix * 1000).toISOString(), source: VERIFIED_RATE_SOURCE };
  } catch {
    return null;
  }
}

function isSupportedPair(baseCurrency: string, targetCurrency: string): boolean {
  const supported = new Set(['USD', 'NGN', 'ZAR', 'GHS', 'KES']);
  return supported.has(baseCurrency.toUpperCase()) && supported.has(targetCurrency.toUpperCase());
}

/**
 * Return the best available verified rate: stored non-expired, then a live
 * fetch (persisted for reuse), then an expired stored rate marked stale.
 * `allowLiveFetch: false` makes checkout-time display strictly cache-only.
 */
export async function getVerifiedRate(
  adminClient: ReturnType<typeof getSupabaseAdmin>,
  baseCurrency: string,
  targetCurrency: string,
  options: { allowLiveFetch?: boolean; ttlHours?: number; nowMs?: number } = {},
): Promise<VerifiedRate | null> {
  const base = baseCurrency.toUpperCase();
  const target = targetCurrency.toUpperCase();
  const nowMs = options.nowMs ?? Date.now();
  const ttlHours = options.ttlHours ?? DEFAULT_TTL_HOURS;
  const supported = isSupportedPair(base, target);

  let stored: Awaited<ReturnType<typeof getStoredExchangeRate>> = null;
  try {
    stored = await getStoredExchangeRate(adminClient, base, target);
  } catch {
    stored = null;
  }

  if (stored && !stored.isExpired && stored.rate > 0) {
    return {
      baseCurrency: base,
      targetCurrency: target,
      rate: stored.rate,
      source: stored.source,
      rateTimestamp: stored.fetchedAt,
      fetchedAt: stored.fetchedAt,
      expiresAt: stored.expiresAt,
      isStale: false,
      isSupportedPair: supported,
    };
  }

  if (options.allowLiveFetch !== false) {
    const live = await fetchVerifiedRate(base, target, fetch, nowMs);
    if (live) {
      const expiresAt = new Date(nowMs + ttlHours * 60 * 60 * 1000).toISOString();
      try {
        await storeExchangeRate(adminClient, null, base, target, live.rate, live.source, ttlHours);
      } catch {
        // A storage failure does not invalidate an otherwise verified rate.
      }
      return { ...live, expiresAt, isStale: false, isSupportedPair: supported };
    }
  }

  if (stored && stored.rate > 0) {
    return {
      baseCurrency: base,
      targetCurrency: target,
      rate: stored.rate,
      source: stored.source,
      rateTimestamp: stored.fetchedAt,
      fetchedAt: stored.fetchedAt,
      expiresAt: stored.expiresAt,
      isStale: true,
      isSupportedPair: supported,
    };
  }

  return null;
}
