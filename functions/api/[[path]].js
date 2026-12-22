// Cloudflare Pages Function: every /api/* request goes through the hardened proxy.
// Secrets/bindings (set in the Pages dashboard, never in the repo):
//   CLOTHSY_API_KEY (secret)  DAILY_TRYON_BUDGET (default 20)  VISITOR_TRYONS_PER_HOUR (default 12)
//   BUDGET_KV (optional KV namespace, shares the daily budget across isolates)
import { createHandler, Budget, VisitorLimiter } from '../../server/proxy-core.js';

let shared = null; // module scope survives between requests in the same isolate
export async function onRequest({ request, env }) {
  if (!shared) shared = {
    budget: new Budget({ perDay: Number(env.DAILY_TRYON_BUDGET || 20), kv: env.BUDGET_KV || null }),
    limiter: new VisitorLimiter({ perHour: Number(env.VISITOR_TRYONS_PER_HOUR || 12) }),
    refunded: new Set(),
  };
  return createHandler({ env, ...shared })(request);
}
