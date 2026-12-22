// Second Look — UI wiring. All decisions live in secondlook.js; all API traffic in clothsy.js.
import { ClothsyClient, HttpTransport, MockTransport, friendly } from './clothsy.js';
import { CATEGORIES, secondLook, planRenders, describeOutfit, VERDICT_TEXT, renderOrder } from './secondlook.js';
import { colorName } from './color.js';
import { normalizePhoto, detectColor, simulateTryOn, fileToDataUrl } from './image.js';
import { demoCloset, demoShop, MANNEQUIN } from './demo.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return n;
};
const CLOSET_KEY = 'secondlook.closet.v1';

const state = {
  mode: 'demo', creditsLeft: null, client: null,
  shop: demoShop(), candidate: null, closet: loadCloset(),
  me: null, // { src, blob, demo }
  personRef: null, garmentRefs: new Map(), chainCache: new Map(), categoryBySrc: new Map(),
  result: null, busy: false,
};
window.__secondLook = state; // handy for the demo video and tests

function loadCloset() {
  try {
    const raw = JSON.parse(localStorage.getItem(CLOSET_KEY));
    if (Array.isArray(raw)) {
      const demo = new Map(demoCloset().map((i) => [i.id, i]));
      return raw.map((i) => (i.demo && demo.has(i.id) ? demo.get(i.id) : i)).filter((i) => i && CATEGORIES[i.category]);
    }
  } catch { /* fresh start */ }
  return demoCloset();
}
function saveCloset() {
  try { localStorage.setItem(CLOSET_KEY, JSON.stringify(state.closet.map((i) => (i.demo ? { id: i.id, demo: true, category: i.category } : i)))); }
  catch { /* storage full: keep in memory */ }
}

// ---------- mode detection ----------
async function initMode() {
  const live = new ClothsyClient({ transport: new HttpTransport() });
  const h = await live.health();
  if (h && h.mode === 'live') {
    Object.assign(state, { mode: 'live', client: live, creditsLeft: h.creditsLeft });
  } else {
    const mock = new MockTransport({ render: (p, g, title) => simulateTryOn(p, g, title, state.categoryBySrc.get(g)), latencyMs: 1800 });
    state.client = new ClothsyClient({ transport: mock, pollMs: 600 });
    state.mode = 'demo'; state.creditsLeft = mock.credits;
  }
  renderMode();
}
function renderMode() {
  const m = $('#mode');
  m.className = `mode ${state.mode}`;
  m.textContent = state.mode === 'live'
    ? `Live · Clothsy AI try-on · ${state.creditsLeft} try-ons left today`
    : 'Demo mode · simulated try-ons (no API key on this server)';
  $('#me-demo').hidden = state.mode === 'live';
  if (state.mode === 'live') { renderShop(); renderCloset(); }
}

// ---------- tiles ----------
function tile(item, { selected, onClick, onRemove, showPrice }) {
  return el('div', { class: `tile${selected ? ' sel' : ''}`, role: 'listitem', tabindex: 0, 'data-id': item.id, onclick: onClick, onkeydown: (e) => { if (e.key === 'Enter') onClick?.(); }, title: `${colorName(item.color)} ${item.name}` },
    el('img', { src: state.mode === 'live' && item.photo ? item.photo : item.image, alt: item.name }),
    el('span', { class: 'sw', style: `background:${item.color}` }),
    el('span', { class: 'nm' }, item.name),
    showPrice && item.price ? el('span', { class: 'pr' }, `$${item.price}`) : null,
    onRemove ? el('button', { class: 'x', 'aria-label': `Remove ${item.name}`, onclick: (e) => { e.stopPropagation(); onRemove(); } }, '×') : null);
}
function renderShop() {
  const box = $('#shop'); box.replaceChildren();
  const list = state.candidate && !state.shop.includes(state.candidate) ? [state.candidate, ...state.shop] : state.shop;
  for (const it of list) box.append(tile(it, { selected: it === state.candidate, showPrice: true, onClick: () => { state.candidate = it; renderShop(); refreshGo(); } }));
}
function renderCloset() {
  const box = $('#closet'); box.replaceChildren();
  for (const it of state.closet) box.append(tile(it, { onRemove: () => { state.closet = state.closet.filter((x) => x !== it); saveCloset(); renderCloset(); } }));
  if (!state.closet.length) box.append(el('p', { class: 'hint' }, 'Empty — add the clothes you own, or load the demo closet.'));
  $('#closet-count').textContent = `${state.closet.length} item${state.closet.length === 1 ? '' : 's'}`;
  refreshGo();
}
function refreshGo() {
  $('#go').disabled = !state.candidate || state.busy;
  const h = $('#go-hint');
  if (h) h.textContent = !state.candidate ? 'Pick an item in step 1 to start.' : state.busy ? 'Dressing you…' : `Checks "${state.candidate.name}" against ${state.closet.length} item${state.closet.length === 1 ? '' : 's'} you own — free, no try-ons used.`;
}

// ---------- forms ----------
function fillCats(sel) { sel.replaceChildren(...Object.entries(CATEGORIES).map(([k, v]) => el('option', { value: k }, v.label))); }
async function readItemForm(prefix) {
  const f = $(`#${prefix}-file`).files[0];
  const name = $(`#${prefix}-name`).value.trim();
  if (!f) throw new Error('Add a photo first.');
  if (!name) throw new Error('Give it a name.');
  const { dataUrl } = await normalizePhoto(await fileToDataUrl(f), { maxSide: 900, quality: 0.85 });
  return { id: `${prefix}-${Date.now().toString(36)}`, name, category: $(`#${prefix}-cat`).value, color: $(`#${prefix}-color`).value, image: dataUrl };
}
function wireAutoColor(prefix) {
  $(`#${prefix}-file`).addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { $(`#${prefix}-color`).value = await detectColor(await fileToDataUrl(f)); } catch { /* keep manual */ }
  });
}

// ---------- the check ----------
function runCheck() {
  if (!state.candidate) return;
  const res = secondLook(state.candidate, state.closet);
  state.result = res;
  const v = VERDICT_TEXT[res.verdict];
  const card = $('#verdict');
  card.hidden = false;
  const outfitRows = res.outfits.slice(0, 6).map((o) => el('div', { class: 'ofit' },
    el('div', { class: 'chips' }, renderOrder(o.items).map((i) => el('img', { src: state.mode === 'live' && i.photo ? i.photo : i.image, alt: i.name, title: i.name }))),
    el('div', {}, el('div', {}, describeOutfit(o)), el('div', { class: 'why' }, o.weakest ? `weakest pair: ${o.weakest.reason}` : 'complete on its own')),
    el('div', {}, el('div', { class: `bar${o.score < 0.62 ? ' lo' : ''}` }, el('i', { style: `width:${Math.round(o.score * 100)}%` })), el('div', { class: 'why' }, `${Math.round(o.score * 100)}% match`))));
  const plan = planRenders(res, { maxOutfits: 3, creditBudget: Math.min(6, state.creditsLeft ?? 6), cache: new Set([...state.chainCache.keys()].filter((k) => state.personRef && k.startsWith(state.personRef.key)).map((k) => 'me' + k.slice(state.personRef.key.length))) });
  state.plan = plan;
  card.replaceChildren(...[
    el('div', { class: 'vhead' }, el('span', { class: `badge ${v.tone}`, id: 'verdict-badge' }, v.title), el('div', {}, el('b', {}, state.candidate.name), state.candidate.price ? ` · $${state.candidate.price}` : '')),
    el('ul', { class: 'reasons' }, res.reasons.map((r) => el('li', {}, r))),
    el('div', { class: 'stats' },
      stat(res.good.length, 'new outfits it makes'), stat(res.before, 'outfits your closet makes now'),
      stat(res.wearsPerYear, 'estimated wears / year'), stat(res.costPerWear != null ? `$${res.costPerWear.toFixed(2)}` : '—', 'cost per wear'),
      stat(res.duplicates.length, 'near-duplicates you own')),
    res.outfits.length ? el('h3', {}, 'Outfits with this item') : null,
    el('div', { class: 'outfits' }, outfitRows),
    !state.closet.length ? el('p', { class: 'hint', id: 'empty-closet-note' }, 'Your closet is empty, so there is nothing to pair it with. Add a few things you own in step 2 — or ',
      el('button', { class: 'link', id: 'verdict-load-demo', onclick: () => { state.closet = demoCloset(); saveCloset(); renderCloset(); runCheck(); } }, 'load the demo closet'), '.') : null,
    plan.chosen.length ? el('div', { class: 'cta' }, el('button', { class: 'primary', id: 'tryon', onclick: runLooks },
      `See me in ${plan.chosen.length === 1 ? 'this outfit' : `the top ${plan.chosen.length} outfits`} · ${plan.credits ? `${plan.credits} try-on${plan.credits === 1 ? '' : 's'}` : 'already rendered'}`)) : null,
    plan.chosen.length ? el('p', { class: 'credit-note', style: 'text-align:center' }, 'Each garment is one Clothsy try-on, layered onto the previous look. Shared layers are reused, not paid twice.') : null].filter(Boolean));
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
const stat = (b, s) => el('div', { class: 'stat' }, el('b', {}, b), el('span', {}, s));

// ---------- try-ons ----------
async function personRef() {
  if (!state.me) throw Object.assign(new Error('Add a photo of yourself (step 3) to see the try-ons.'), { code: 'NO_PHOTO' });
  if (!state.me.demo && !$('#me-consent').checked) throw Object.assign(new Error('Please tick the consent box in step 3 first.'), { code: 'CONSENT_REQUIRED' });
  if (state.personRef && state.personRef.expires > Date.now()) return state.personRef.ref;
  const file = state.mode === 'live' ? state.me.blob : { type: 'image/jpeg', size: 1, src: state.me.src };
  const up = await state.client.uploadImage(file, { filename: 'me.jpg' });
  state.personRef = { ref: { imageId: up.id }, expires: Date.parse(up.expiresAt) - 60e3, key: `me:${up.id}` };
  return state.personRef.ref;
}
async function garmentRef(item) {
  const c = state.garmentRefs.get(item.id);
  if (c && c.expires > Date.now()) return c.ref;
  state.categoryBySrc.set(item.image, item.category);
  let file;
  if (state.mode === 'live') file = (await normalizePhoto(item.photo || item.image, { maxSide: 1200 })).blob;
  else file = { type: 'image/png', size: 1, src: item.image };
  const up = await state.client.uploadImage(file, { filename: `${item.id}.jpg` });
  const ref = { imageId: up.id };
  state.garmentRefs.set(item.id, { ref, expires: Date.parse(up.expiresAt) - 60e3 });
  return ref;
}

async function runLooks() {
  const box = $('#looks');
  box.hidden = false;
  let person;
  try { person = await personRef(); } catch (e) { box.replaceChildren(el('p', { class: 'err', id: 'looks-err' }, e.code === 'NO_PHOTO' || e.code === 'CONSENT_REQUIRED' ? e.message : friendly(e))); box.scrollIntoView({ behavior: 'smooth' }); return; }
  state.busy = true; refreshGo(); $('#tryon').disabled = true;
  const grid = el('div', { class: 'looks-grid' });
  const summary = el('p', { class: 'credit-note', id: 'looks-summary' }, 'Dressing you…');
  box.replaceChildren(el('h2', {}, 'You, in your new outfits'), summary, grid);
  box.scrollIntoView({ behavior: 'smooth' });
  const before = { ...state.client.stats };
  const latencies = [];
  for (const { outfit } of state.plan.chosen) {
    const label = describeOutfit(outfit);
    const pic = el('div', { class: 'pic' }, el('div', { class: 'spinner' }));
    const log = el('ul', { class: 'steps-log' });
    const fig = el('figure', { class: 'look' }, pic, el('figcaption', {}, el('span', { class: 'ai' }, 'AI-generated try-on'), el('div', {}, label), log));
    grid.append(fig);
    try {
      const steps = renderOrder(outfit.items);
      const garments = [];
      for (const it of steps) garments.push({ key: it.id, ref: await garmentRef(it), title: it.name });
      const lines = new Map();
      const out = await state.client.runChain(person, garments, {
        cache: state.chainCache, personKey: state.personRef.key,
        onStep: (s) => {
          let li = lines.get(s.index); if (!li) { li = el('li'); lines.set(s.index, li); log.append(li); }
          if (s.cached) li.textContent = `${s.garment.title} — reused`;
          else if (s.phase === 'done') { li.textContent = `${s.garment.title} — ${(s.latencyMs / 1000).toFixed(1)} s`; latencies.push(s.latencyMs); }
          else li.textContent = `${s.garment.title} — dressing…`;
        },
      });
      pic.replaceChildren(el('img', { src: out.finalUrl, alt: `AI-generated preview of you wearing ${label}` }));
      fig.dataset.done = '1';
    } catch (e) {
      pic.replaceChildren(el('p', { class: 'err' }, friendly(e)));
      fig.dataset.done = 'err';
      if (e.code === 'INSUFFICIENT_CREDITS' || e.code === 'BUDGET_EXHAUSTED') break;
    }
  }
  const used = state.client.stats.starts - before.starts;
  const reused = state.client.stats.cacheHits - before.cacheHits;
  const avg = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length / 1000 : 0;
  summary.textContent = `${used} try-on${used === 1 ? '' : 's'} made, ${reused} reused${latencies.length ? ` · average ${avg.toFixed(1)} s per garment` : ''}. AI-generated previews — the real fit may differ.`;
  const d = (k) => state.client.stats[k] - before[k];
  const rows = [
    ['POST /images', d('uploads'), 'photos uploaded once, ids reused for 24 h'],
    ['POST /tryons', d('starts'), 'garment try-ons started (1 credit each)'],
    ['GET /tryons/{id}', d('polls'), 'status polls, every 2.5 s'],
    ['re-host', d('rehosts'), 'results re-uploaded so the next layer can use them'],
    ['retries', d('retries'), 'same Idempotency-Key, 1-2-4 s backoff'],
    ['cache hits', d('cacheHits'), 'outfit layers reused instead of paid again'],
  ];
  box.append(el('details', { class: 'api', id: 'api-panel', open: true },
    el('summary', {}, `Under the hood: ${state.mode === 'live' ? 'Clothsy AI API' : 'simulated Clothsy API (demo mode)'} calls for these looks`),
    el('table', {}, rows.map(([a, n, w]) => el('tr', {}, el('td', {}, a), el('td', {}, el('b', {}, n)), el('td', {}, w))))));
  if (state.creditsLeft != null) { state.creditsLeft = Math.max(0, state.creditsLeft - used); renderMode(); }
  state.busy = false; refreshGo();
}

// ---------- me ----------
async function setMe(src, demo) {
  if (demo) state.me = { src, demo: true };
  else { const n = await normalizePhoto(src); state.me = { src: n.dataUrl, blob: n.blob, demo: false }; }
  state.personRef = null; state.chainCache.clear();
  const img = $('#me-img'); img.src = state.me.src; img.hidden = false;
  $('#me-hint').textContent = demo ? 'Using the illustrated demo model (demo mode only).' : 'Photo ready. It is only sent when you ask for try-ons.';
}

// ---------- one-click demo for first-time visitors ----------
async function quickDemo() {
  if (state.busy) return;
  state.candidate = state.shop.find((i) => i.id === 's-rust-overshirt') || state.shop[0];
  if (!state.closet.length) { state.closet = demoCloset(); saveCloset(); renderCloset(); }
  renderShop(); refreshGo();
  if (state.mode !== 'live' && !state.me) await setMe(MANNEQUIN, true);
  runCheck();
}

// ---------- boot ----------
function boot() {
  fillCats($('#cand-cat')); fillCats($('#own-cat'));
  wireAutoColor('cand'); wireAutoColor('own');
  $('#cand-add').addEventListener('click', async () => {
    try { const it = await readItemForm('cand'); const p = Number($('#cand-price').value); if (p > 0) it.price = p; state.candidate = it; renderShop(); refreshGo(); }
    catch (e) { alert(e.message); }
  });
  $('#own-add').addEventListener('click', async () => {
    try { state.closet.push(await readItemForm('own')); saveCloset(); renderCloset(); } catch (e) { alert(e.message); }
  });
  $('#closet-demo').addEventListener('click', () => { state.closet = demoCloset(); saveCloset(); renderCloset(); });
  $('#closet-clear').addEventListener('click', () => { state.closet = []; saveCloset(); renderCloset(); });
  $('#me-file').addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) await setMe(await fileToDataUrl(f), false); });
  $('#me-demo').addEventListener('click', () => setMe(MANNEQUIN, true));
  $('#go').addEventListener('click', runCheck);
  $('#quick-demo').addEventListener('click', quickDemo);
  renderShop(); renderCloset(); refreshGo();
  initMode();
}
boot();
