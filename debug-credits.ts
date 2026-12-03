import dotenv from 'dotenv';
import { resolve } from 'node:path';

(async () => {
  dotenv.config({ path: resolve(process.cwd(), '.env') });
  const { loadEnv } = await import('./apps/api/src/config/env.ts');
  loadEnv();
  const { getSupabaseAdmin } = await import('./apps/api/src/integrations/supabase/client.ts');
  const { getCreditCatalogue } = await import('./apps/api/src/modules/pricing/credit-pricing.service.ts');
  try {
    const result = await getCreditCatalogue(getSupabaseAdmin(), 'NG', 'NGN');
    console.log('RESULT', JSON.stringify(result));
  } catch (error) {
    const e = error as { message?: string; code?: string; details?: string; hint?: string };
    console.log('ERROR', e.message, 'code=', e.code, 'details=', e.details, 'hint=', e.hint);
  }
})();
