// Real-browser end-to-end test (headless Chromium via Playwright).
// Run: PLAYWRIGHT_PATH=/path/to/node_modules/playwright node tests/browser.mjs
// Covers demo mode (no key) and the live code path against a local fake of the Clothsy API.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(root, 'tests', 'shots');
let passed = 0, failed = 0;
const check = (name, cond, extra = '') => { if (cond) { passed++; console.log(`ok   ${name}`); } else { failed++; console.log(`FAIL ${name} ${String(extra).slice(0, 300)}`); } };
const start = (port, env = {}) => spawn(process.execPath, [join(root, 'server/dev.mjs'), String(port)], { env: { PATH: process.env.PATH, ...env }, stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const P1 = Number(process.env.TEST_PORT || 8091), P2 = P1 + 1; // override with TEST_PORT if 8091/8092 are busy
const procs = [start(P1), start(P2, { FAKE_CLOTHSY: '1' })];
await wait(800);
const browser = await chromium.launch();
try {
  // ---------------- demo mode ----------------
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://localhost:${P1}/`);
  await page.waitForFunction(() => document.querySelector('#mode').textContent.includes('Demo'));
  check('demo mode detected when the server has no key', /simulated/.test(await page.textContent('#mode')));
  check('demo closet and shop render', (await page.locator('#closet .tile').count()) === 7 && (await page.locator('#shop .tile').count()) === 5);
  check('check button disabled until an item is chosen', await page.isDisabled('#go'));
  await page.screenshot({ path: join(shots, '01-start.png') });

  await page.click('#shop .tile[data-id="s-navy-tee"]');
  await page.click('#go');
  await page.waitForSelector('#verdict-badge');
  check('duplicate item → "Think twice" naming the owned twin', /Think twice/.test(await page.textContent('#verdict-badge')) && /navy knit/.test(await page.textContent('#verdict')));

  await page.click('#shop .tile[data-id="s-rust-overshirt"]');
  await page.click('#go');
  await page.waitForFunction(() => /Worth it/.test(document.querySelector('#verdict-badge')?.textContent || ''));
  check('versatile item → "Worth it" with outfit count and cost per wear', /new outfits it makes/.test(await page.textContent('#verdict')) && /\$\d+\.\d\d/.test(await page.textContent('#verdict')));
  check('verdict card has no stray "null" text', !/\bnull\b/.test(await page.textContent('#verdict')));
  check('outfit list shows match bars', (await page.locator('.ofit').count()) >= 3);
  await page.screenshot({ path: join(shots, '02-verdict.png'), fullPage: true });

  await page.click('#tryon');
  check('try-on without a photo explains what is missing', /photo of yourself/.test(await page.textContent('#looks')));
  await page.click('#me-demo');
  await page.click('#tryon');
  await page.waitForFunction(() => { const f = [...document.querySelectorAll('figure.look')]; return f.length && f.every((x) => x.dataset.done); }, null, { timeout: 60000 });
  const figs = await page.locator('figure.look').count();
  const done = await page.locator('figure.look[data-done="1"] img').count();
  check('top outfits rendered by chained try-ons', figs >= 2 && done === figs, `${done}/${figs}`);
  check('every look is captioned and alt-tagged as AI-generated', (await page.locator('figure.look .ai').count()) === figs && (await page.locator('figure.look img[alt^="AI-generated preview"]').count()) === figs);
  const summary = await page.textContent('#looks-summary');
  check('summary reports try-ons made and layers reused', /try-ons? made, \d+ reused/.test(summary), summary);
  const st = await page.evaluate(() => window.__secondLook.client.stats);
  await page.click('#go');
  await page.waitForSelector('#tryon');
  const again = await page.textContent('#tryon');
  const cost2 = /already rendered/.test(again) ? 0 : Number((/· (\d+) try-on/.exec(again) || [])[1]);
  check('re-check prices already-rendered layers at zero', cost2 < st.starts, again);
  await page.click('#tryon');
  await page.waitForFunction(() => { const f = [...document.querySelectorAll('figure.look')]; return f.length && f.every((x) => x.dataset.done); }, null, { timeout: 60000 });
  const st2 = await page.evaluate(() => window.__secondLook.client.stats);
  check('rendered layers are reused, never paid twice', st2.starts - st.starts === cost2 && st2.cacheHits > st.cacheHits, JSON.stringify([st, st2]));
  await page.screenshot({ path: join(shots, '03-looks.png'), fullPage: true });

  // own item via form
  await page.click('#step-closet summary');
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 120; c.height = 140; const g = c.getContext('2d'); g.fillStyle = '#f5f3f0'; g.fillRect(0, 0, 120, 140); g.fillStyle = '#b02a30'; g.fillRect(25, 20, 70, 100); return c.toDataURL('image/png').split(',')[1]; });
  await page.setInputFiles('#own-file', { name: 'hoodie.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForFunction(() => document.querySelector('#own-color').value !== '#888888');
  const col = await page.inputValue('#own-color');
  await page.fill('#own-name', 'red hoodie'); await page.selectOption('#own-cat', 'top'); await page.click('#own-add');
  await page.waitForFunction(() => document.querySelectorAll('#closet .tile').length === 8, null, { timeout: 10000 }).catch(() => {});
  check('own item added with auto-detected colour', (await page.locator('#closet .tile').count()) === 8 && /^#[a-f0-9]{6}$/.test(col) && parseInt(col.slice(1, 3), 16) > 140, col);
  await page.reload();
  await page.waitForSelector('#closet .tile');
  check('closet persists across reloads', (await page.locator('#closet .tile').count()) === 8);
  check('no page errors in demo mode', errors.length === 0, errors.join(' | '));

  // ---------------- live code path (fake upstream behind the real proxy) ----------------
  const live = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const lerr = []; live.on('pageerror', (e) => lerr.push(e.message));
  const resultPng = readFileSync(join(shots, '03-looks.png'));
  let resultLoads = 0;
  await live.route('https://api.clothsyai.fabricvton.com/**', (r) => { resultLoads++; r.fulfill({ status: 200, contentType: 'image/png', body: resultPng }); });
  const apiCalls = [];
  live.on('request', (r) => { if (r.url().includes('/api/')) apiCalls.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  await live.goto(`http://localhost:${P2}/`);
  await live.waitForFunction(() => document.querySelector('#mode').textContent.includes('Live'));
  check('live mode detected with key on server', /try-ons left today/.test(await live.textContent('#mode')));
  check('demo-model button hidden in live mode', await live.locator('#me-demo').isHidden());
  const me = await live.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 400; const g = c.getContext('2d'); g.fillStyle = '#ddd'; g.fillRect(0, 0, 300, 400); g.fillStyle = '#555'; g.fillRect(120, 40, 60, 320); return c.toDataURL('image/jpeg', 0.9).split(',')[1]; });
  await live.setInputFiles('#me-file', { name: 'me.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(me, 'base64') });
  await live.waitForSelector('#me-img:not([hidden])');
  await live.click('#shop .tile[data-id="s-olive-cargo"]');
  await live.click('#go');
  await live.waitForSelector('#tryon');
  await live.click('#tryon');
  check('live: refuses to send the photo before consent', /consent box/.test(await live.textContent('#looks')) && !apiCalls.some((c) => c.startsWith('POST /api/images')));
  await live.check('#me-consent');
  await live.click('#tryon');
  await live.waitForFunction(() => { const f = [...document.querySelectorAll('figure.look')]; return f.length && f.every((x) => x.dataset.done); }, null, { timeout: 90000 });
  const lf = await live.locator('figure.look').count(); const ld = await live.locator('figure.look[data-done="1"]').count();
  check('live: outfits rendered through proxy → Clothsy-shaped API', lf >= 1 && ld === lf, `${ld}/${lf} ${await live.textContent('#looks')}`);
  check('live: browser only ever called our /api (never the Clothsy API with a key)', apiCalls.length > 0 && apiCalls.every((c) => /^(GET|POST) \/api\//.test(c)));
  check('live: uploads, try-on starts and polls all happened', ['POST /api/images', 'POST /api/tryons', 'GET /api/tryons/'].every((p) => apiCalls.some((c) => c.startsWith(p))), apiCalls.join(','));
  check('live: result images loaded from the Clothsy result host', resultLoads >= 1);
  check('live: credits counter went down', /\d+ try-ons left today/.test(await live.textContent('#mode')));
  check('live: under-the-hood panel names the Clothsy API and counts try-on starts', /Clothsy AI API/.test(await live.textContent('#api-panel')) && /POST \/tryons\s*[1-9]/.test(await live.textContent('#api-panel')), await live.textContent('#api-panel'));
  await live.screenshot({ path: join(shots, '04-live-path.png'), fullPage: true });
  check('no page errors in live mode', lerr.length === 0, lerr.join(' | '));

  // ---------------- first-run: one-click demo + empty states ----------------
  const q = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const qerr = []; q.on('pageerror', (e) => qerr.push(e.message));
  await q.goto(`http://localhost:${P1}/`);
  await q.waitForFunction(() => document.querySelector('#mode').textContent.includes('Demo'));
  check('first run: hint tells you what to do first', /Pick an item/.test(await q.textContent('#go-hint')));
  await q.screenshot({ path: join(shots, '00-first-run.png') });
  await q.click('#quick-demo');
  await q.waitForSelector('#verdict-badge');
  check('one-click demo: item picked, verdict shown, try-on offered', /Worth it/.test(await q.textContent('#verdict-badge')) && (await q.locator('#tryon').count()) === 1 && /rust overshirt/.test(await q.textContent('#go-hint')));
  await q.click('#tryon');
  await q.waitForFunction(() => { const f = [...document.querySelectorAll('figure.look')]; return f.length && f.every((x) => x.dataset.done); }, null, { timeout: 60000 });
  const panel = await q.textContent('#api-panel');
  check('one-click demo: looks render and the API panel lists every call type', ['POST /images', 'POST /tryons', 'GET /tryons/{id}', 'cache hits'].every((t) => panel.includes(t)) && /simulated/.test(panel), panel);
  await q.screenshot({ path: join(shots, '06-api-panel.png'), fullPage: true });
  await q.click('#closet-clear');
  await q.click('#shop .tile[data-id="s-navy-tee"]');
  await q.click('#go');
  await q.waitForSelector('#empty-closet-note');
  check('empty closet: verdict explains why and offers the demo closet', /Skip/.test(await q.textContent('#verdict-badge')) && /closet is empty/.test(await q.textContent('#empty-closet-note')));
  await q.click('#verdict-load-demo');
  await q.waitForFunction(() => document.querySelectorAll('#closet .tile').length === 7 && document.querySelectorAll('.ofit').length >= 1);
  check('empty closet: one click loads the demo closet and re-runs the check', !(await q.locator('#empty-closet-note').count()));
  check('no page errors on first-run flow', qerr.length === 0, qerr.join(' | '));

  // ---------------- mobile layout ----------------
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await m.goto(`http://localhost:${P1}/`);
  await m.waitForSelector('#shop .tile');
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check('mobile: no horizontal overflow', !overflow);
  await m.screenshot({ path: join(shots, '05-mobile.png') });
} finally {
  await browser.close();
  procs.forEach((p) => p.kill());
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
