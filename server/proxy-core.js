// Server-side proxy for the Clothsy try-on API. Runs as a Cloudflare Pages Function
// (functions/api/[[path]].js) and inside the local dev server (server/dev.mjs).
// Web-standard Request/Response only. Holds CLOTHSY_API_KEY; the browser never sees it.
//
// Hardening for a public judge demo with a 100-credit key:
//  - only four routes are forwarded, with field whitelists
//  - consent:true and an Idempotency-Key are mandatory
//  - re-hosting only accepts Clothsy's own result URLs (no open fetch proxy / SSRF)
//  - a daily credit budget and a per-visitor hourly cap protect the shared key
//  - same-origin only

export const CLOTHSY_BASE = 'https://api.clothsyai.fabricvton.com/api/v1';
export const RESULT_HOST = 'api.clothsyai.fabricvton.com';
const MAX_IMAGE = 4 * 1024 * 1024;

const json = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });
const err = (status, code, error) => json(status, { error, code });

// Credit budget per UTC day. In-memory by default (per isolate); pass a KV-like store
// ({get, put}) to share it across isolates.
export class Budget {
  constructor({ perDay = 20, kv = null, now = Date.now } = {}) { Object.assign(this, { perDay, kv, now }); this.mem = new Map(); }
  #day() { return new Date(this.now()).toISOString().slice(0, 10); }
  async used() { const d = this.#day(); if (this.kv) return Number((await this.kv.get(`b:${d}`)) || 0); return this.mem.get(d) || 0; }
  async #set(v) { const d = this.#day(); if (this.kv) await this.kv.put(`b:${d}`, String(v), { expirationTtl: 172800 }); else this.mem.set(d, v); }
  async remaining() { return Math.max(0, this.perDay - (await this.used())); }
  async take() { const u = await this.used(); if (u >= this.perDay) return false; await this.#set(u + 1); return true; }
  async refund() { const u = await this.used(); if (u > 0) await this.#set(u - 1); }
}

export class VisitorLimiter {
  constructor({ perHour = 12, now = Date.now } = {}) { Object.assign(this, { perHour, now }); this.m = new Map(); }
  allow(ip) {
    const t = this.now();
    const arr = (this.m.get(ip) || []).filter((x) => t - x < 3600e3);
    if (arr.length >= this.perHour) { this.m.set(ip, arr); return false; }
    arr.push(t); this.m.set(ip, arr);
    if (this.m.size > 5000) this.m.clear();
    return true;
  }
}

const isHttps = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && !x.port; } catch { return false; } };

export function createHandler({ env, fetchImpl = fetch, budget, limiter, refunded = new Set() }) {
  const key = env.CLOTHSY_API_KEY;
  budget = budget || new Budget({ perDay: Number(env.DAILY_TRYON_BUDGET || 20), kv: env.BUDGET_KV || null });
  limiter = limiter || new VisitorLimiter({ perHour: Number(env.VISITOR_TRYONS_PER_HOUR || 12) });
  const auth = () => ({ Authorization: `Bearer ${key}` });
  const relay = async (r) => {
    const text = await r.text();
    return new Response(text, { status: r.status, headers: { 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store', ...(r.headers.get('retry-after') ? { 'Retry-After': r.headers.get('retry-after') } : {}) } });
  };

  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, '') || '/';
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return err(403, 'FORBIDDEN_ORIGIN', 'same-origin only');

    if (request.method === 'GET' && path === '/health') {
      return json(200, key ? { mode: 'live', creditsLeft: await budget.remaining() } : { mode: 'off' });
    }
    if (!key) return err(503, 'NOT_CONFIGURED', 'No Clothsy key on this deployment — the app runs in demo mode.');
    const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'local';

    if (request.method === 'POST' && path === '/images') {
      const len = Number(request.headers.get('content-length') || 0);
      if (len > MAX_IMAGE + 64 * 1024) return err(413, 'IMAGE_TOO_LARGE', 'Image over 4 MB');
      const ct = request.headers.get('content-type') || '';
      if (!ct.startsWith('multipart/form-data')) return err(400, 'UNSUPPORTED_IMAGE', 'multipart/form-data required');
      const form = await request.formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') return err(400, 'UNSUPPORTED_IMAGE', 'file field required');
      if (!/^image\/(jpeg|png)$/.test(file.type)) return err(400, 'UNSUPPORTED_IMAGE', 'JPEG or PNG only');
      if (file.size > MAX_IMAGE) return err(413, 'IMAGE_TOO_LARGE', 'Image over 4 MB');
      const fd = new FormData();
      fd.append('file', file, file.name || 'photo.jpg');
      return relay(await fetchImpl(`${CLOTHSY_BASE}/images`, { method: 'POST', headers: auth(), body: fd }));
    }

    if (request.method === 'POST' && path === '/images/from-url') {
      let body; try { body = await request.json(); } catch { return err(400, 'BAD_JSON', 'JSON body required'); }
      let u; try { u = new URL(body.url); } catch { return err(400, 'INVALID_IMAGE_URL', 'bad url'); }
      if (u.protocol !== 'https:' || u.hostname !== RESULT_HOST || u.port) return err(400, 'INVALID_IMAGE_URL', 'only Clothsy result images can be re-hosted');
      const img = await fetchImpl(u.toString(), { redirect: 'manual' });
      if (img.status !== 200) return err(400, 'IMAGE_DOWNLOAD_FAILED', `result fetch returned ${img.status}`);
      const type = (img.headers.get('content-type') || '').split(';')[0];
      if (!/^image\/(jpeg|png)$/.test(type)) return err(400, 'UNSUPPORTED_IMAGE', `result is ${type || 'unknown'}`);
      const buf = await img.arrayBuffer();
      if (buf.byteLength > MAX_IMAGE) return err(413, 'IMAGE_TOO_LARGE', 'result over 4 MB');
      const fd = new FormData();
      fd.append('file', new Blob([buf], { type }), type === 'image/png' ? 'look.png' : 'look.jpg');
      return relay(await fetchImpl(`${CLOTHSY_BASE}/images`, { method: 'POST', headers: auth(), body: fd }));
    }

    if (request.method === 'POST' && path === '/tryons') {
      const idem = request.headers.get('idempotency-key') || '';
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(idem)) return err(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key required');
      let b; try { b = await request.json(); } catch { return err(400, 'BAD_JSON', 'JSON body required'); }
      if (b.consent !== true) return err(403, 'CONSENT_REQUIRED', 'consent must be true');
      const out = { consent: true };
      for (const f of ['personImageId', 'garmentImageId']) if (typeof b[f] === 'string' && /^img_[A-Za-z0-9._-]{1,600}$/.test(b[f])) out[f] = b[f];
      for (const f of ['personImageUrl', 'garmentImageUrl']) if (typeof b[f] === 'string') { if (!isHttps(b[f])) return err(400, 'INVALID_IMAGE_URL', `${f} must be https`); out[f] = b[f]; }
      if (!!out.personImageId === !!out.personImageUrl || !!out.garmentImageId === !!out.garmentImageUrl) return err(400, 'BAD_REQUEST', 'exactly one person and one garment image');
      if (typeof b.title === 'string') out.title = b.title.slice(0, 120);
      if (!limiter.allow(ip)) return err(429, 'RATE_LIMITED', 'Try-on limit for this visitor reached — try again later.');
      if (!(await budget.take())) return err(429, 'BUDGET_EXHAUSTED', 'Daily demo try-on budget used up.');
      const r = await fetchImpl(`${CLOTHSY_BASE}/tryons`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json', 'Idempotency-Key': idem }, body: JSON.stringify(out) });
      if (r.status >= 300) await budget.refund();
      return relay(r);
    }

    const m = /^\/tryons\/([A-Za-z0-9-]{1,80})$/.exec(path);
    if (request.method === 'GET' && m) {
      const r = await fetchImpl(`${CLOTHSY_BASE}/tryons/${m[1]}`, { headers: auth() });
      // failed try-ons are refunded by Clothsy — mirror that in our budget
      if (r.status === 200) {
        const text = await r.text();
        try { if (JSON.parse(text).status === 'failed' && !refunded.has(m[1])) { refunded.add(m[1]); await budget.refund(); } } catch { /* pass through */ }
        return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      }
      return relay(r);
    }
    return err(404, 'NOT_FOUND', 'no such endpoint');
  };
}
