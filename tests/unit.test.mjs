// Unit + integration tests. Run: node --test tests/  (or: npm test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToRgb, rgbToHex, deltaE, harmony, isNeutral, dominantColor, colorName } from '../src/color.js';
import { allOutfits, scoreOutfit, secondLook, planRenders, renderOrder, findDuplicates, validateItem } from '../src/secondlook.js';
import { ClothsyClient, HttpTransport, MockTransport, StartLimiter, ClothsyError, friendly } from '../src/clothsy.js';
import { createHandler, Budget, VisitorLimiter } from '../server/proxy-core.js';
import { createFakeClothsy, FAKE_KEY } from '../server/fake-clothsy.js';
import { demoCloset, demoShop } from '../src/demo.js';

const it = (id, category, color, extra = {}) => ({ id, name: id, category, color, ...extra });
const noSleep = () => Promise.resolve();

// ---------------- colour ----------------
test('hex <-> rgb round trip', () => {
  assert.deepEqual(hexToRgb('#1f7a55'), { r: 31, g: 122, b: 85 });
  assert.equal(rgbToHex({ r: 31, g: 122, b: 85 }), '#1f7a55');
  assert.throws(() => hexToRgb('blue'));
});
test('deltaE: identical 0, navy vs navy small, navy vs red large', () => {
  assert.equal(deltaE('#123456', '#123456'), 0);
  assert.ok(deltaE('#22325a', '#1f2f52') < 5);
  assert.ok(deltaE('#22325a', '#c0392b') > 40);
});
test('neutrals and harmony', () => {
  assert.ok(isNeutral('#f2f2ee') && isNeutral('#1d1d1f') && isNeutral('#808080'));
  assert.ok(!isNeutral('#e0218a'));
  assert.ok(harmony('#1d1d1f', '#e0218a').score >= 0.85, 'neutral anchors any colour');
  assert.ok(harmony('#2d3f6b', '#b98a55').score >= 0.75, 'navy + camel is complementary');
  assert.ok(harmony('#e0218a', '#2d6b3f').score >= 0.75 || harmony('#e0218a', '#2d6b3f').reason.includes('complement'));
  assert.ok(harmony('#e0218a', '#e8c21c').score < 0.62, 'hot pink + saturated yellow compete');
});
test('dominantColor ignores the photo background', () => {
  const W = 40, H = 40, px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4; const inside = x > 10 && x < 30 && y > 8 && y < 34;
    px.set(inside ? [160, 60, 40, 255] : [245, 243, 240, 255], i);
  }
  const c = dominantColor(px, W, H, { sampleStep: 1 });
  assert.ok(deltaE(c, '#a03c28') < 6, c);
});
test('colour names', () => {
  assert.equal(colorName('#1f2f52'), 'navy');
  assert.equal(colorName('#f8f8f8'), 'white');
  assert.equal(colorName('#5b6b3a'), 'green');
});

// ---------------- engine ----------------
test('allOutfits builds top+bottom, dress, with optional outer', () => {
  const c = [it('t', 'top', '#ffffff'), it('b', 'bottom', '#000000'), it('d', 'dress', '#1f7a55'), it('o', 'outer', '#5a7fae')];
  const o = allOutfits(c).map((x) => x.map((i) => i.id).sort().join('+')).sort();
  assert.deepEqual(o, ['b+o+t', 'b+t', 'd', 'd+o']);
});
test('render order puts bottom before top and outer last', () => {
  const o = renderOrder([it('o', 'outer', '#000000'), it('t', 'top', '#ffffff'), it('b', 'bottom', '#000000')]);
  assert.deepEqual(o.map((i) => i.category), ['bottom', 'top', 'outer']);
});
test('validateItem rejects bad input', () => {
  assert.throws(() => validateItem(it('x', 'hat', '#000000')));
  assert.throws(() => validateItem(it('x', 'top', 'red')));
});
test('duplicate: a second navy tee is flagged "think twice"', () => {
  const r = secondLook(demoShop().find((s) => s.id === 's-navy-tee'), demoCloset());
  assert.equal(r.verdict, 'think-twice');
  assert.equal(r.duplicates[0].item.id, 'c-navy-knit');
  assert.match(r.reasons[0], /already own/);
});
test('versatile piece with neutrals → buy', () => {
  const r = secondLook(demoShop().find((s) => s.id === 's-rust-overshirt'), demoCloset());
  assert.equal(r.verdict, 'buy', JSON.stringify(r.reasons));
  assert.ok(r.good.length >= 3);
  assert.ok(r.costPerWear > 0 && r.costPerWear <= 3);
});
test('nothing to wear it with → skip', () => {
  const r = secondLook(it('cargo', 'bottom', '#5b6b3a', { price: 55 }), [it('pink', 'top', '#e0218a'), it('red', 'top', '#d62828')]);
  assert.equal(r.verdict, 'skip');
  const r2 = secondLook(it('cargo', 'bottom', '#5b6b3a', { price: 55 }), []);
  assert.equal(r2.verdict, 'skip');
  assert.match(r2.reasons[0], /nothing it can be worn with/);
});
test('dress always forms an outfit on its own', () => {
  const r = secondLook(it('dress', 'dress', '#1f7a55', { price: 79 }), []);
  assert.equal(r.good.length, 1);
  assert.notEqual(r.verdict, 'skip');
});
test('every demo shop item gets a verdict and the verdicts differ', () => {
  const v = demoShop().map((s) => secondLook(s, demoCloset()).verdict);
  assert.ok(v.every(Boolean));
  assert.ok(new Set(v).size >= 3, v.join(','));
});
test('planRenders: respects budget, reuses shared prefixes, prefers variety', () => {
  const r = secondLook(demoShop().find((s) => s.id === 's-rust-overshirt'), demoCloset());
  const p = planRenders(r, { maxOutfits: 3, creditBudget: 6 });
  assert.ok(p.chosen.length >= 2);
  assert.ok(p.credits <= 6);
  assert.equal(p.credits, p.chosen.reduce((s, c) => s + c.cost, 0));
  const tight = planRenders(r, { maxOutfits: 3, creditBudget: 2 });
  assert.ok(tight.credits <= 2);
  // cached prefixes cost nothing
  const first = p.chosen[0];
  let prefix = 'me'; const keys = new Set(first.steps.map((s) => (prefix += `>${s.id}`)));
  const again = planRenders(r, { maxOutfits: 1, creditBudget: 6, cache: keys });
  assert.equal(again.chosen[0].cost, 0);
});

// ---------------- client (against the in-browser mock transport) ----------------
const file = (type = 'image/jpeg') => ({ type, size: 10, src: 'data:x' });
test('client: upload → try-on → poll → success via mock', async () => {
  let t = 0; const now = () => t;
  const mock = new MockTransport({ render: async (p, g) => `look(${p}|${g})`, now, latencyMs: 5000 });
  const c = new ClothsyClient({ transport: mock, now, sleep: async (ms) => { t += ms; }, pollMs: 2500 });
  const me = await c.uploadImage(file());
  const g = await c.uploadImage(file('image/png'));
  const out = await c.runTryon({ person: { imageId: me.id }, garment: { imageId: g.id }, title: 'tee', consent: true });
  assert.match(out.resultUrl, /^look\(/);
  assert.ok(c.stats.polls >= 2);
  assert.equal(mock.credits, 99);
});
test('client: refuses without consent, wrong type, too large', async () => {
  const c = new ClothsyClient({ transport: new MockTransport({}), sleep: noSleep });
  await assert.rejects(c.startTryon({ person: { url: 'https://a/b.jpg' }, garment: { url: 'https://a/c.jpg' }, consent: false }), (e) => e.code === 'CONSENT_REQUIRED');
  await assert.rejects(c.uploadImage({ type: 'image/webp', size: 1 }), (e) => e.code === 'UNSUPPORTED_IMAGE');
  await assert.rejects(c.uploadImage({ type: 'image/jpeg', size: 5e6 }), (e) => e.code === 'IMAGE_TOO_LARGE');
});
test('client: retries 503 with the same Idempotency-Key, never retries 422', async () => {
  const seen = [];
  const transport = { calls: 0, async request(m, p, o) { seen.push(o.headers?.['Idempotency-Key']); this.calls++; if (this.calls === 1) return { status: 503, headers: new Map(), body: { code: 'UNAVAILABLE' } }; return { status: 201, headers: new Map(), body: { id: 'x', status: 'pending' } }; } };
  const c = new ClothsyClient({ transport, sleep: noSleep });
  const r = await c.startTryon({ person: { url: 'https://a/p.jpg' }, garment: { url: 'https://a/g.jpg' }, consent: true });
  assert.equal(seen.length, 2); assert.equal(seen[0], seen[1]); assert.equal(r.idempotencyKey, seen[0]);
  const t2 = { n: 0, async request() { this.n++; return { status: 422, headers: new Map(), body: { code: 'PERSON_PHOTO_REJECTED', error: 'x' } }; } };
  const c2 = new ClothsyClient({ transport: t2, sleep: noSleep });
  await assert.rejects(c2.startTryon({ person: { url: 'https://a/p.jpg' }, garment: { url: 'https://a/g.jpg' }, consent: true }), (e) => e.code === 'PERSON_PHOTO_REJECTED');
  assert.equal(t2.n, 1);
  assert.match(friendly({ code: 'PERSON_PHOTO_REJECTED' }), /one adult/);
});
test('client: honours Retry-After on 429', async () => {
  const waits = [];
  const t = { n: 0, async request() { this.n++; return this.n === 1 ? { status: 429, headers: new Map([['retry-after', '7']]), body: { code: 'RATE_LIMITED' } } : { status: 200, headers: new Map(), body: { id: 'x', status: 'success', resultUrl: 'https://r' } }; } };
  const c = new ClothsyClient({ transport: t, sleep: async (ms) => waits.push(ms) });
  await c.getTryon('x');
  assert.deepEqual(waits, [7000]);
});
test('start limiter: 13th start within a minute waits', () => {
  let t = 0; const l = new StartLimiter({ now: () => t });
  for (let i = 0; i < 12; i++) { assert.equal(l.waitMs(), 0); l.record(); t += 1000; }
  assert.ok(l.waitMs() > 40000);
  t += 60000; assert.equal(l.waitMs(), 0);
});
test('client: failed try-on surfaces TRYON_FAILED (credit refunded by mock)', async () => {
  let t = 0; const now = () => t;
  const mock = new MockTransport({ render: () => Promise.reject(new Error('boom')), now, latencyMs: 10 });
  const c = new ClothsyClient({ transport: mock, now, sleep: async (ms) => { t += ms; } });
  const me = await c.uploadImage(file()); const g = await c.uploadImage(file());
  await assert.rejects(c.runTryon({ person: { imageId: me.id }, garment: { imageId: g.id }, consent: true }), (e) => e.code === 'TRYON_FAILED');
  assert.equal(mock.credits, 100);
});
test('runChain: layers garments, reuses cached prefix for a second outfit', async () => {
  let t = 0; const now = () => t;
  const mock = new MockTransport({ render: async (p, g) => `[${p}+${g}]`, now, latencyMs: 100 });
  const c = new ClothsyClient({ transport: mock, now, sleep: async (ms) => { t += ms; } });
  const me = await c.uploadImage({ type: 'image/jpeg', size: 1, src: 'ME' });
  const up = async (s) => ({ imageId: (await c.uploadImage({ type: 'image/png', size: 1, src: s })).id });
  const jeans = { key: 'jeans', ref: await up('JEANS'), title: 'jeans' };
  const tee = { key: 'tee', ref: await up('TEE'), title: 'tee' };
  const jacket = { key: 'jacket', ref: await up('JACKET'), title: 'jacket' };
  const cache = new Map();
  const a = await c.runChain({ imageId: me.id }, [jeans, tee], { cache });
  assert.equal(a.finalUrl, '[[ME+JEANS]+TEE]');
  const b = await c.runChain({ imageId: me.id }, [jeans, tee, jacket], { cache });
  assert.equal(b.finalUrl, '[[[ME+JEANS]+TEE]+JACKET]');
  assert.equal(c.stats.starts, 3, 'jeans and tee were reused, only the jacket was new');
  assert.equal(c.stats.cacheHits, 2);
});

// ---------------- proxy + fake upstream (the live code path) ----------------
const ORIGIN = 'http://localhost:9999';
const viaProxy = (handler, ip = '1.2.3.4') => ({ fetchImpl: async (u, init = {}) => { const h = new Headers(init.headers || {}); h.set('x-forwarded-for', ip); return handler(new Request(new URL(u, ORIGIN), { ...init, headers: h })); } });
function liveClient(opts = {}) {
  const fake = createFakeClothsy({ pollsUntilDone: 2, ...opts.fake });
  const budget = new Budget({ perDay: opts.perDay ?? 20 });
  const handler = createHandler({ env: { CLOTHSY_API_KEY: FAKE_KEY }, fetchImpl: fake.fetch, budget, limiter: new VisitorLimiter({ perHour: opts.perHour ?? 50 }) });
  const client = new ClothsyClient({ transport: new HttpTransport({ base: `${ORIGIN}/api`, ...viaProxy(handler) }), sleep: noSleep });
  return { fake, budget, handler, client };
}
const jpeg = (tag = 'p') => new Blob([new Uint8Array([255, 216, 255, tag.charCodeAt(0)])], { type: 'image/jpeg' });

test('proxy: health says off without a key and refuses API calls', async () => {
  const h = createHandler({ env: {}, fetchImpl: () => { throw new Error('must not call upstream'); } });
  const r = await h(new Request(`${ORIGIN}/api/health`));
  assert.deepEqual(await r.json(), { mode: 'off' });
  const r2 = await h(new Request(`${ORIGIN}/api/tryons/abc`));
  assert.equal(r2.status, 503);
});
test('proxy + client: full live path, key added server-side only', async () => {
  const { fake, client } = liveClient();
  assert.equal((await client.health()).mode, 'live');
  const me = await client.uploadImage(jpeg('m'));
  const g = await client.uploadImage(jpeg('g'));
  const out = await client.runTryon({ person: { imageId: me.id }, garment: { imageId: g.id }, title: 'navy tee', consent: true });
  assert.match(out.resultUrl, /^https:\/\/api\.clothsyai\.fabricvton\.com\/i\//);
  const upstream = fake.log.filter((l) => !l.path.startsWith('/i/'));
  assert.ok(upstream.every((l) => l.auth === `Bearer ${FAKE_KEY}`));
  assert.ok(upstream.find((l) => l.path === '/api/v1/tryons').idem.length >= 8);
});
test('proxy: chained try-on falls back to re-hosting when Clothsy will not fetch a result URL', async () => {
  const { fake, client } = liveClient({ fake: { rejectUrlPerson: true } });
  const me = await client.uploadImage(jpeg('m'));
  const g1 = { key: 'jeans', ref: { imageId: (await client.uploadImage(jpeg('j'))).id }, title: 'jeans' };
  const g2 = { key: 'tee', ref: { imageId: (await client.uploadImage(jpeg('t'))).id }, title: 'tee' };
  const out = await client.runChain({ imageId: me.id }, [g1, g2]);
  assert.ok(out.finalUrl);
  assert.equal(client.stats.rehosts, 1);
  assert.ok(fake.log.some((l) => l.path.startsWith('/i/')), 'proxy downloaded the previous look');
});
test('proxy: rejects non-Clothsy re-host URLs (no open proxy / SSRF)', async () => {
  const { handler } = liveClient();
  for (const url of ['https://evil.example/x.jpg', 'http://api.clothsyai.fabricvton.com/i/x', 'https://api.clothsyai.fabricvton.com:8443/i/x', 'file:///etc/passwd']) {
    const r = await handler(new Request(`${ORIGIN}/api/images/from-url`, { method: 'POST', body: JSON.stringify({ url }), headers: { 'content-type': 'application/json' } }));
    assert.equal(r.status, 400, url);
  }
});
test('proxy: enforces consent, idempotency key, field whitelist, https URLs, same origin', async () => {
  const { handler, fake } = liveClient();
  const post = (body, headers = {}) => handler(new Request(`${ORIGIN}/api/tryons`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'idempotency-key': 'abcdefgh1234', ...headers } }));
  assert.equal((await post({ personImageUrl: 'https://a/p.jpg', garmentImageUrl: 'https://a/g.jpg' })).status, 403);
  assert.equal((await handler(new Request(`${ORIGIN}/api/tryons`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }))).status, 400);
  assert.equal((await post({ consent: true, personImageUrl: 'http://a/p.jpg', garmentImageUrl: 'https://a/g.jpg' })).status, 400);
  assert.equal((await post({ consent: true, personImageUrl: 'https://a/p.jpg' })).status, 400);
  assert.equal((await post({ consent: true, personImageUrl: 'https://a/p.jpg', garmentImageUrl: 'https://a/g.jpg' }, { origin: 'https://evil.example' })).status, 403);
  const before = fake.log.length;
  await post({ consent: true, personImageUrl: 'https://a/p.jpg', garmentImageUrl: 'https://a/g.jpg', webhook: 'https://evil', extra: 1 });
  assert.equal(fake.log.length, before + 1);
});
test('proxy: daily budget and per-visitor cap protect the shared key; failures are refunded', async () => {
  const { client, budget } = liveClient({ perDay: 2 });
  const me = await client.uploadImage(jpeg());
  const g = await client.uploadImage(jpeg('g'));
  await client.runTryon({ person: { imageId: me.id }, garment: { imageId: g.id }, consent: true });
  await assert.rejects(client.runTryon({ person: { imageId: me.id }, garment: { imageId: g.id }, title: 'FAIL_ME', consent: true }), (e) => e.code === 'TRYON_FAILED');
  assert.equal(await budget.remaining(), 1, 'failed try-on gave its budget back');
  await client.runTryon({ person: { imageId: me.id }, garment: { imageId: g.id }, consent: true });
  await assert.rejects(client.runTryon({ person: { imageId: me.id }, garment: { imageId: g.id }, consent: true }), (e) => e.code === 'BUDGET_EXHAUSTED');
  const v = liveClient({ perHour: 1 });
  const me2 = await v.client.uploadImage(jpeg()); const g2 = await v.client.uploadImage(jpeg('g'));
  await v.client.runTryon({ person: { imageId: me2.id }, garment: { imageId: g2.id }, consent: true });
  await assert.rejects(v.client.startTryon({ person: { imageId: me2.id }, garment: { imageId: g2.id }, consent: true }), (e) => e.status === 429);
});
test('proxy: rejects non-image uploads and oversize files', async () => {
  const { client } = liveClient();
  await assert.rejects(client.uploadImage(new Blob(['x'], { type: 'image/gif' })), (e) => e.code === 'UNSUPPORTED_IMAGE');
  const t = new HttpTransport({ base: `${ORIGIN}/api`, ...viaProxy(liveClient().handler) });
  const r = await t.request('POST', '/images', { file: new Blob([new Uint8Array(4 * 1024 * 1024 + 10)], { type: 'image/jpeg' }) });
  assert.equal(r.status, 413);
});
test('ClothsyError carries status and code', () => {
  const e = new ClothsyError('x', { status: 402, code: 'INSUFFICIENT_CREDITS' });
  assert.equal(e.status, 402); assert.match(friendly(e), /credits/);
});
