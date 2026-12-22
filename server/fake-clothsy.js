// A faithful fake of the Clothsy try-on API (per the public docs), used by the tests and
// by `FAKE_CLOTHSY=1 node server/dev.mjs` to exercise the real proxy + HTTP client path
// without spending credits. It is a fetch() implementation.
export const FAKE_KEY = 'test_key_not_real';
export const RESULT_ORIGIN = 'https://api.clothsyai.fabricvton.com';

export function createFakeClothsy({ pollsUntilDone = 2, credits = 100, key = FAKE_KEY, resultBytes = null, rejectUrlPerson = false } = {}) {
  const images = new Map(); // id -> {type, bytes}
  const tryons = new Map(); // id -> {polls, status, person, garment}
  const byKey = new Map();
  const log = [];
  let n = 0;
  const state = { credits, log, images, tryons };
  const res = (status, body, headers = {}) => new Response(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const e = (status, code) => res(status, { error: code, code });

  state.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    log.push({ method, path: url.pathname, auth: headers.get('authorization'), idem: headers.get('idempotency-key') });
    if (url.pathname.startsWith('/i/')) {
      const img = images.get(url.pathname.slice(3));
      if (!img) return new Response('nf', { status: 404 });
      return new Response(img.bytes, { status: 200, headers: { 'content-type': img.type } });
    }
    if (headers.get('authorization') !== `Bearer ${key}`) return e(401, 'INVALID_API_KEY');
    const p = url.pathname.replace('/api/v1', '');
    if (method === 'POST' && p === '/images') {
      const fd = init.body;
      const file = fd?.get?.('file');
      if (!file || typeof file === 'string') return e(400, 'UNSUPPORTED_IMAGE');
      if (!/^image\/(jpeg|png)$/.test(file.type)) return e(400, 'UNSUPPORTED_IMAGE');
      if (file.size > 4 * 1024 * 1024) return e(413, 'IMAGE_TOO_LARGE');
      const id = `img_fake${++n}`;
      images.set(id, { type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
      return res(201, { id, expiresAt: new Date(Date.now() + 864e5).toISOString() });
    }
    if (method === 'POST' && p === '/tryons') {
      const idem = headers.get('idempotency-key');
      if (!idem || !/^[A-Za-z0-9_-]{8,128}$/.test(idem)) return e(400, 'MISSING_IDEMPOTENCY_KEY');
      if (byKey.has(idem)) return res(201, { id: byKey.get(idem), status: 'pending', pollUrl: `/api/v1/tryons/${byKey.get(idem)}` });
      const b = JSON.parse(init.body);
      if (b.consent !== true) return e(403, 'CONSENT_REQUIRED');
      if (state.credits <= 0) return e(402, 'INSUFFICIENT_CREDITS');
      if (b.personImageUrl && rejectUrlPerson) return e(400, 'IMAGE_DOWNLOAD_FAILED');
      for (const k of ['personImageId', 'garmentImageId']) if (b[k] && !images.has(b[k])) return e(400, 'INVALID_IMAGE_ID');
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
      byKey.set(idem, id);
      tryons.set(id, { polls: 0, status: 'pending', body: b });
      return res(201, { id, status: 'pending', pollUrl: `/api/v1/tryons/${id}` });
    }
    const m = /^\/tryons\/(.+)$/.exec(p);
    if (method === 'GET' && m) {
      const t = tryons.get(m[1]);
      if (!t) return e(404, 'NOT_FOUND');
      t.polls++;
      if (t.polls < pollsUntilDone) return res(200, { id: m[1], status: 'pending', resultUrl: null });
      if (t.status === 'pending') {
        if (t.body.title === 'FAIL_ME') { t.status = 'failed'; }
        else {
          t.status = 'success'; state.credits--;
          // result = the person image passed through (stands in for the generated look)
          const src = t.body.personImageId ? images.get(t.body.personImageId) : null;
          const rid = `res${++n}`;
          images.set(rid, resultBytes ? { type: 'image/png', bytes: resultBytes } : (src || { type: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) }));
          t.resultUrl = `${RESULT_ORIGIN}/i/${rid}`;
        }
      }
      if (t.status === 'failed') return res(200, { id: m[1], status: 'failed', resultUrl: null, message: 'That try-on did not finish. Your credit has been returned.' });
      return res(200, { id: m[1], status: 'success', resultUrl: t.resultUrl });
    }
    return e(404, 'NOT_FOUND');
  };
  return state;
}
