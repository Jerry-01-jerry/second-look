// The "Second Look" engine: given the closet you already own and one item you are
// thinking of buying, work out what it adds — new outfits, duplicates, cost per wear —
// and which outfits are worth spending try-on credits on. Pure, deterministic, tested.
import { harmony, deltaE, colorName } from './color.js';

export const CATEGORIES = {
  top: { label: 'Top', baseWears: 30, layer: 1 },
  bottom: { label: 'Bottom', baseWears: 40, layer: 1 },
  dress: { label: 'Dress / one-piece', baseWears: 14, layer: 1 },
  outer: { label: 'Jacket / outer layer', baseWears: 25, layer: 2 },
};

// Try-on render order: the outer layer goes on last so it sits over the base.
const RENDER_ORDER = { dress: 0, bottom: 1, top: 2, outer: 3 };

export const GOOD_OUTFIT = 0.62; // mean pairwise harmony needed to count as a "real" outfit
export const DUPLICATE_DELTA_E = 14; // same category + closer than this = you own it already

export function validateItem(it) {
  if (!it || typeof it !== 'object') throw new Error('item missing');
  if (!CATEGORIES[it.category]) throw new Error(`unknown category: ${it.category}`);
  if (!/^#[0-9a-f]{6}$/i.test(it.color || '')) throw new Error(`item ${it.name || it.id} needs a #rrggbb colour`);
  return it;
}

// Every wearable combination (top+bottom, dress) with or without one outer layer.
export function allOutfits(items) {
  const by = (c) => items.filter((i) => i.category === c);
  const bases = [];
  for (const t of by('top')) for (const b of by('bottom')) bases.push([t, b]);
  for (const d of by('dress')) bases.push([d]);
  const out = [];
  for (const base of bases) {
    out.push(base);
    for (const o of by('outer')) out.push([...base, o]);
  }
  return out;
}

export const SOLO_SCORE = 0.75; // a dress on its own is a complete outfit

export function scoreOutfit(outfit) {
  if (outfit.length === 1) return { score: SOLO_SCORE, pairs: [], weakest: null };
  const pairs = [];
  for (let i = 0; i < outfit.length; i++) {
    for (let j = i + 1; j < outfit.length; j++) {
      const h = harmony(outfit[i].color, outfit[j].color);
      pairs.push({ a: outfit[i], b: outfit[j], ...h });
    }
  }
  const score = pairs.length ? pairs.reduce((s, p) => s + p.score, 0) / pairs.length : 0;
  const weakest = pairs.reduce((w, p) => (!w || p.score < w.score ? p : w), null);
  return { score, pairs, weakest };
}

export function renderOrder(outfit) {
  return [...outfit].sort((a, b) => RENDER_ORDER[a.category] - RENDER_ORDER[b.category]);
}

export function findDuplicates(candidate, closet) {
  return closet
    .filter((i) => i.category === candidate.category)
    .map((i) => ({ item: i, dE: deltaE(i.color, candidate.color) }))
    .filter((d) => d.dE < DUPLICATE_DELTA_E)
    .sort((a, b) => a.dE - b.dE);
}

// The core check.
export function secondLook(candidate, closet, { price = candidate.price } = {}) {
  validateItem(candidate);
  closet.forEach(validateItem);
  const withIt = [...closet, candidate];
  const outfits = allOutfits(withIt)
    .filter((o) => o.includes(candidate))
    .map((o) => ({ items: o, ...scoreOutfit(o) }))
    .sort((a, b) => b.score - a.score || a.items.length - b.items.length);
  const good = outfits.filter((o) => o.score >= GOOD_OUTFIT);
  // outfits the closet could already make without the candidate
  const before = allOutfits(closet).map(scoreOutfit).filter((o) => o.score >= GOOD_OUTFIT).length;
  const duplicates = findDuplicates(candidate, closet);
  const cat = CATEGORIES[candidate.category];
  // wears per year: grows with how many distinct good outfits use it, shrinks if it duplicates something
  const versatility = Math.min(1, 0.25 + good.length / 6);
  const dupPenalty = duplicates.length ? 0.5 : 1;
  const wearsPerYear = Math.max(1, Math.round(cat.baseWears * versatility * dupPenalty));
  const costPerWear = Number.isFinite(price) && price > 0 ? price / wearsPerYear : null;

  const reasons = [];
  let verdict;
  if (duplicates.length) {
    const d = duplicates[0].item;
    verdict = 'think-twice';
    reasons.push(`You already own ${article(d)} — "${d.name}" looks almost the same colour (ΔE ${duplicates[0].dE.toFixed(1)}).`);
  }
  if (!good.length) {
    verdict = 'skip';
    reasons.push(outfits.length
      ? `Nothing in your closet pairs well with it — best match only scores ${pct(outfits[0].score)}.`
      : `You own nothing it can be worn with yet (it needs ${needs(candidate.category)}).`);
  } else {
    reasons.push(`It makes ${good.length} new outfit${good.length === 1 ? '' : 's'} with what you own (your closet makes ${before} outfit${before === 1 ? "" : "s"} today).`);
  }
  if (costPerWear != null) reasons.push(`About ${wearsPerYear} wears a year → ${money(costPerWear)} per wear.`);
  if (!verdict) {
    if (good.length >= 3 && (costPerWear == null || costPerWear <= 3)) verdict = 'buy';
    else if (good.length >= 1) verdict = 'maybe';
  }
  if (verdict === 'maybe' && costPerWear != null && costPerWear > 3) reasons.push('Cost per wear is on the high side for how often you would reach for it.');
  return { verdict, reasons, outfits, good, before, duplicates, wearsPerYear, costPerWear };
}

export const VERDICT_TEXT = {
  buy: { title: 'Worth it', tone: 'good' },
  maybe: { title: 'Maybe — see the outfits', tone: 'mid' },
  'think-twice': { title: 'Think twice', tone: 'warn' },
  skip: { title: 'Skip it', tone: 'bad' },
};

// Choose which outfits to render with try-on credits: best-scoring first, prefer variety
// (don't render three outfits that differ only by jacket), stay within the credit budget.
// Each outfit costs one credit per garment, minus garments already rendered on the same
// prefix (the chained try-on cache reuses e.g. "photo + jeans").
export function planRenders(result, { maxOutfits = 3, creditBudget = 6, cache = new Set() } = {}) {
  const chosen = [];
  const seenBases = new Set();
  let credits = 0;
  const local = new Set(cache);
  const pool = [...result.good, ...result.outfits.filter((o) => !result.good.includes(o))];
  for (const o of pool) {
    if (chosen.length >= maxOutfits) break;
    const baseKey = o.items.filter((i) => i.category !== 'outer').map((i) => i.id).sort().join('+');
    if (seenBases.has(baseKey) && pool.length > maxOutfits) continue;
    const steps = renderOrder(o.items);
    let cost = 0;
    const keys = [];
    let prefix = 'me';
    for (const s of steps) { prefix += `>${s.id}`; keys.push(prefix); if (!local.has(prefix)) cost++; }
    if (credits + cost > creditBudget) continue;
    credits += cost;
    keys.forEach((k) => local.add(k));
    seenBases.add(baseKey);
    chosen.push({ outfit: o, steps, cost });
  }
  return { chosen, credits };
}

export function describeOutfit(o) {
  return renderOrder(o.items).map((i) => i.name).join(' + ');
}

const pct = (s) => `${Math.round(s * 100)}%`;
const money = (v) => `$${v.toFixed(2)}`;
const article = (i) => `a ${colorName(i.color)} ${CATEGORIES[i.category].label.toLowerCase()}`;
const needs = (c) => ({ top: 'a bottom', bottom: 'a top', dress: 'nothing — add it and it counts', outer: 'a top + bottom or a dress' }[c]);
