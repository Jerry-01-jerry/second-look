// Clothsy AI try-on client. One code path for live and demo mode: the client speaks
// HTTP-shaped requests to a *transport*. In live mode the transport is our own
// server proxy (/api/*), which adds the secret key — the key never reaches the browser.
// In demo mode the transport is an in-browser simulator with the same contract,
// so everything above it (retries, polling, chaining, caching, budgets) is exercised.

export class ClothsyError extends Error {
  constructor(message, { status = 0, code = 'UNKNOWN', retryAfter = null } = {}) {
    super(message);
    this.name = 'ClothsyError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

// Per the Clothsy docs: retry these with the SAME Idempotency-Key; never retry 4xx unchanged.
export const RETRYABLE_STATUS = new Set([429, 500, 502, 503]);
// A previous result URL could not be used as the next person image → re-host it.
const URL_INPUT_CODES = new Set(['INVALID_IMAGE_URL', 'IMAGE_DOWNLOAD_FAILED']);

// What we tell a shopper for each documented error code.
export const FRIENDLY = {
  PERSON_PHOTO_REJECTED: 'Please use a clear photo of just you — one adult, ideally full-length, facing the camera.',
  IMAGE_REJECTED: 'That photo could not be used for a try-on. Try a different one.',
  GARMENT_REJECTED: 'This item is not available for virtual try-on.',
  IMAGE_TOO_LARGE: 'That image is over 4 MB — it should have been resized; try another.',
  UNSUPPORTED_IMAGE: 'Only JPEG or PNG images work.',
  INSUFFICIENT_CREDITS: 'The try-on credits for this demo are used up. The closet check still works without pictures.',
  CONSENT_REQUIRED: 'Consent is required before your photo can be used.',
  INVALID_IMAGE_ID: 'Your uploaded photo expired (24 h). Add it again.',
  RATE_LIMITED: 'Lots of try-ons right now — waiting a moment.',
  TRYON_FAILED: 'That try-on did not finish (no credit was used). Try again.',
  BUDGET_EXHAUSTED: 'This public demo has used its daily try-on allowance. The closet check still works.',
};
export const friendly = (e) => FRIENDLY[e?.code] || e?.message || 'Something went wrong.';

export function newIdempotencyKey(rand = Math.random) {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'k' + Array.from({ length: 24 }, () => Math.floor(rand() * 36).toString(36)).join('');
}

// Sliding-window limiter: Clothsy allows 12 try-on starts per minute per account.
export class StartLimiter {
  constructor({ max = 12, windowMs = 60000, now = Date.now } = {}) { this.max = max; this.windowMs = windowMs; this.now = now; this.times = []; }
  waitMs() {
    const t = this.now();
    this.times = this.times.filter((x) => t - x < this.windowMs);
    return this.times.length < this.max ? 0 : this.windowMs - (t - this.times[0]) + 5;
  }
  record() { this.times.push(this.now()); }
}

const refKey = (r) => (r.imageId ? `id:${r.imageId}` : `url:${r.url}`);

export class ClothsyClient {
  constructor({ transport, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, pollMs = 2500, maxPollMs = 180000, maxRetries = 3, limiter } = {}) {
    if (!transport) throw new Error('transport required');
    Object.assign(this, { transport, sleep, now, pollMs, maxPollMs, maxRetries });
    this.limiter = limiter || new StartLimiter({ now });
    this.stats = { starts: 0, polls: 0, retries: 0, uploads: 0, rehosts: 0, cacheHits: 0 };
  }

  async #call(method, path, opts = {}, { retry = true } = {}) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await this.transport.request(method, path, opts);
      } catch (netErr) {
        if (retry && attempt < this.maxRetries) { this.stats.retries++; await this.sleep(1000 * 2 ** attempt); continue; }
        throw new ClothsyError(`network error: ${netErr.message}`, { code: 'NETWORK' });
      }
      if (res.status >= 200 && res.status < 300) return res;
      const body = res.body || {};
      const retryAfter = Number(res.headers?.get?.('retry-after')) || null;
      const err = new ClothsyError(body.error || `HTTP ${res.status}`, { status: res.status, code: body.code || `HTTP_${res.status}`, retryAfter });
      if (retry && RETRYABLE_STATUS.has(res.status) && attempt < this.maxRetries) {
        this.stats.retries++;
        await this.sleep(retryAfter ? retryAfter * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      throw err;
    }
  }

  async health() {
    try {
      const r = await this.transport.request('GET', '/health', {});
      return r.status === 200 ? r.body : null;
    } catch { return null; }
  }

  async uploadImage(blob, { filename = 'photo.jpg' } = {}) {
    const type = blob?.type || '';
    if (!/^image\/(jpeg|png)$/.test(type)) throw new ClothsyError('Only JPEG or PNG', { code: 'UNSUPPORTED_IMAGE', status: 400 });
    if (blob.size > 4 * 1024 * 1024) throw new ClothsyError('Image over 4 MB', { code: 'IMAGE_TOO_LARGE', status: 413 });
    this.stats.uploads++;
    const res = await this.#call('POST', '/images', { file: blob, filename });
    return res.body; // { id, expiresAt }
  }

  // Re-host a previous try-on result so it can be the next person image (via our proxy).
  async rehost(url) {
    this.stats.rehosts++;
    const res = await this.#call('POST', '/images/from-url', { json: { url } });
    return res.body;
  }

  buildTryonBody({ person, garment, title, consent }) {
    if (consent !== true) throw new ClothsyError('consent must be true', { code: 'CONSENT_REQUIRED', status: 403 });
    const body = { consent: true };
    if (person?.imageId) body.personImageId = person.imageId; else if (person?.url) body.personImageUrl = person.url; else throw new Error('person image required');
    if (garment?.imageId) body.garmentImageId = garment.imageId; else if (garment?.url) body.garmentImageUrl = garment.url; else throw new Error('garment image required');
    if (title) body.title = String(title).slice(0, 120);
    return body;
  }

  async startTryon(args, { idempotencyKey = newIdempotencyKey() } = {}) {
    const body = this.buildTryonBody(args);
    const wait = this.limiter.waitMs();
    if (wait) await this.sleep(wait);
    this.limiter.record();
    this.stats.starts++;
    const res = await this.#call('POST', '/tryons', { json: body, headers: { 'Idempotency-Key': idempotencyKey } });
    return { ...res.body, idempotencyKey };
  }

  async getTryon(id) {
    this.stats.polls++;
    const res = await this.#call('GET', `/tryons/${encodeURIComponent(id)}`, {});
    return res.body;
  }

  async runTryon(args, { onProgress = () => {}, idempotencyKey } = {}) {
    const t0 = this.now();
    const started = await this.startTryon(args, { idempotencyKey });
    let state = started;
    onProgress({ phase: 'started', id: started.id, elapsedMs: 0 });
    while (state.status !== 'success' && state.status !== 'failed') {
      if (this.now() - t0 > this.maxPollMs) throw new ClothsyError('Try-on took too long', { code: 'TIMEOUT' });
      await this.sleep(this.pollMs);
      state = await this.getTryon(started.id);
      onProgress({ phase: 'polling', id: started.id, elapsedMs: this.now() - t0 });
    }
    if (state.status === 'failed') throw new ClothsyError(state.message || 'Try-on failed', { code: 'TRYON_FAILED', status: 200 });
    return { id: started.id, resultUrl: state.resultUrl, latencyMs: this.now() - t0 };
  }

  // Dress a person in several garments, one try-on per garment, each step wearing the
  // previous result. `cache` maps a prefix key ("me>jeans>tee") to a result so outfits that
  // share a base reuse it instead of paying again. Returns every intermediate look.
  async runChain(person, garments, { cache = new Map(), onStep = () => {}, personKey = refKey(person) } = {}) {
    let current = person;
    let prefix = personKey;
    const steps = [];
    for (let i = 0; i < garments.length; i++) {
      const g = garments[i];
      prefix += `>${g.key}`;
      const hit = cache.get(prefix);
      if (hit && (!hit.expiresAt || hit.expiresAt > this.now())) {
        this.stats.cacheHits++;
        steps.push({ ...hit, garment: g, cached: true });
        onStep({ index: i, garment: g, cached: true, resultUrl: hit.resultUrl });
        current = hit.ref || { url: hit.resultUrl };
        continue;
      }
      onStep({ index: i, garment: g, cached: false, phase: 'start' });
      let out;
      try {
        out = await this.runTryon({ person: current, garment: g.ref, title: g.title, consent: true },
          { onProgress: (p) => onStep({ index: i, garment: g, ...p }) });
      } catch (e) {
        if (i > 0 && URL_INPUT_CODES.has(e.code) && current.url) {
          // the previous look's URL was not fetchable by Clothsy — upload its bytes instead
          const up = await this.rehost(current.url);
          current = { imageId: up.id };
          out = await this.runTryon({ person: current, garment: g.ref, title: g.title, consent: true },
            { onProgress: (p) => onStep({ index: i, garment: g, ...p }) });
        } else throw e;
      }
      const entry = { resultUrl: out.resultUrl, latencyMs: out.latencyMs, expiresAt: this.now() + 23.5 * 3600e3, ref: { url: out.resultUrl } };
      cache.set(prefix, entry);
      steps.push({ ...entry, garment: g, cached: false });
      onStep({ index: i, garment: g, cached: false, phase: 'done', resultUrl: out.resultUrl, latencyMs: out.latencyMs });
      current = entry.ref;
    }
    return { finalUrl: steps.length ? steps[steps.length - 1].resultUrl : null, steps };
  }
}

// ---- transports -------------------------------------------------------------

// Live: talks to our own proxy (same origin). The proxy holds CLOTHSY_API_KEY.
export class HttpTransport {
  constructor({ base = '/api', fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) { this.base = base; this.fetch = fetchImpl; }
  async request(method, path, { json, file, filename, headers = {} } = {}) {
    const init = { method, headers: { ...headers } };
    if (json) { init.body = JSON.stringify(json); init.headers['Content-Type'] = 'application/json'; }
    if (file) { const fd = new FormData(); fd.append('file', file, filename || 'image.jpg'); init.body = fd; }
    const r = await this.fetch(this.base + path, init);
    let body = null;
    try { body = await r.json(); } catch { body = null; }
    return { status: r.status, headers: r.headers, body };
  }
}

// Demo: an in-browser stand-in for the Clothsy API with the same request/response
// shapes, latency, idempotency, error codes and credit accounting. `render` produces
// the preview image (in the browser: a canvas composite clearly marked SIMULATED).
export class MockTransport {
  constructor({ render, now = Date.now, latencyMs = 2600, credits = 100, failNext = null } = {}) {
    Object.assign(this, { render, now, latencyMs, credits });
    this.images = new Map();
    this.tryons = new Map();
    this.byKey = new Map();
    this.failNext = failNext; // { status, code } injected once, for tests
    this.n = 0;
  }
  #err(status, code, error) { return { status, headers: new Map(), body: { error, code } }; }
  #src(ref) {
    if (ref.personImageId || ref.garmentImageId) {
      const s = this.images.get(ref.personImageId || ref.garmentImageId);
      return s ? s : null;
    }
    return ref.personImageUrl || ref.garmentImageUrl || null;
  }
  async request(method, path, opts = {}) {
    if (this.failNext) { const f = this.failNext; this.failNext = null; return this.#err(f.status, f.code, f.code); }
    if (method === 'GET' && path === '/health') return { status: 200, headers: new Map(), body: { mode: 'demo', creditsLeft: this.credits } };
    if (method === 'POST' && path === '/images') {
      const f = opts.file;
      if (!f || !/^image\/(jpeg|png)$/.test(f.type || '')) return this.#err(400, 'UNSUPPORTED_IMAGE', 'JPEG or PNG only');
      const id = `img_demo_${++this.n}`;
      this.images.set(id, f.src || f);
      return { status: 201, headers: new Map(), body: { id, expiresAt: new Date(this.now() + 864e5).toISOString() } };
    }
    if (method === 'POST' && path === '/images/from-url') {
      const id = `img_demo_${++this.n}`;
      this.images.set(id, opts.json.url);
      return { status: 201, headers: new Map(), body: { id, expiresAt: new Date(this.now() + 864e5).toISOString() } };
    }
    if (method === 'POST' && path === '/tryons') {
      const key = opts.headers?.['Idempotency-Key'];
      if (!key || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) return this.#err(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key required');
      if (this.byKey.has(key)) return { status: 201, headers: new Map(), body: { id: this.byKey.get(key), status: 'pending' } };
      const b = opts.json || {};
      if (b.consent !== true) return this.#err(403, 'CONSENT_REQUIRED', 'consent must be true');
      if (this.credits <= 0) return this.#err(402, 'INSUFFICIENT_CREDITS', 'no credits');
      const person = this.#src({ personImageId: b.personImageId, personImageUrl: b.personImageUrl });
      const garment = this.#src({ garmentImageId: b.garmentImageId, garmentImageUrl: b.garmentImageUrl });
      if (!person || !garment) return this.#err(400, 'INVALID_IMAGE_ID', 'unknown image id');
      const id = `demo-${++this.n}`;
      this.byKey.set(key, id);
      this.credits--; // charged on start here, refunded on failure, like the real thing
      const job = { id, status: 'pending', startedAt: this.now(), person, garment, title: b.title };
      this.tryons.set(id, job);
      job.promise = Promise.resolve(this.render ? this.render(person, garment, b.title) : `demo://${id}`)
        .then((url) => { job.url = url; }, () => { job.renderFailed = true; });
      return { status: 201, headers: new Map(), body: { id, status: 'pending', pollUrl: `/api/v1/tryons/${id}` } };
    }
    const m = /^\/tryons\/(.+)$/.exec(path);
    if (method === 'GET' && m) {
      const job = this.tryons.get(decodeURIComponent(m[1]));
      if (!job) return this.#err(404, 'NOT_FOUND', 'no such try-on');
      if (this.now() - job.startedAt < this.latencyMs) return { status: 200, headers: new Map(), body: { id: job.id, status: 'pending', resultUrl: null } };
      await job.promise;
      if (job.renderFailed) { if (!job.refunded) { job.refunded = true; this.credits++; } return { status: 200, headers: new Map(), body: { id: job.id, status: 'failed', resultUrl: null, message: 'That try-on did not finish. Your credit has been returned.' } }; }
      return { status: 200, headers: new Map(), body: { id: job.id, status: 'success', resultUrl: job.url } };
    }
    return this.#err(404, 'NOT_FOUND', 'no endpoint');
  }
}
