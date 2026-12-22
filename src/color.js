// Colour maths for garments: dominant colour from pixels, perceptual distance, harmony.
// Pure functions, no DOM — unit-tested in Node.

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) throw new Error(`bad hex colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex({ r, g, b }) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function rgbToHsl({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: h * 60, s, l };
}

// sRGB -> CIE Lab (D65)
export function rgbToLab({ r, g, b }) {
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = (R * 0.2126 + G * 0.7152 + B * 0.0722);
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X), fy = f(Y), fz = f(Z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

// CIE76 ΔE — good enough to say "these two navy tees look the same".
export function deltaE(hexA, hexB) {
  const a = rgbToLab(hexToRgb(hexA)), b = rgbToLab(hexToRgb(hexB));
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

export function isNeutral(hex) {
  const { s, l } = rgbToHsl(hexToRgb(hex));
  return s < 0.18 || l < 0.14 || l > 0.9;
}

const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// 0..1 — how well two garment colours sit together, with a human reason.
export function harmony(hexA, hexB) {
  const A = rgbToHsl(hexToRgb(hexA)), B = rgbToHsl(hexToRgb(hexB));
  const contrast = Math.abs(A.l - B.l);
  const nA = isNeutral(hexA), nB = isNeutral(hexB);
  if (nA && nB) return { score: contrast > 0.12 ? 0.9 : 0.7, reason: 'neutral on neutral' };
  if (nA || nB) return { score: 0.88, reason: 'neutral anchors the colour' };
  const d = hueGap(A.h, B.h);
  let score, reason;
  if (d < 25) { score = contrast > 0.15 ? 0.82 : 0.6; reason = contrast > 0.15 ? 'tonal (same hue, different depth)' : 'same hue, same depth — reads flat'; }
  else if (d < 60) { score = 0.78; reason = 'analogous colours'; }
  else if (d >= 150) { score = 0.8; reason = 'complementary colours'; }
  else if (d >= 105) { score = 0.6; reason = 'split / triad contrast — bold'; }
  else { score = 0.4; reason = 'hues compete'; }
  // two loud, saturated colours fight unless complementary
  if (A.s > 0.75 && B.s > 0.75 && d < 150 && d >= 25) { score -= 0.12; reason += ', both very saturated'; }
  return { score: Math.max(0, Math.min(1, score)), reason };
}

// Dominant colour of a garment from RGBA pixels (Uint8ClampedArray-like).
// Ignores transparent pixels and the near-white / near-uniform photo background
// sampled from the image border, then runs a small k-means.
export function dominantColor(pixels, width, height, { k = 4, sampleStep = 2 } = {}) {
  const px = [];
  const border = [];
  for (let y = 0; y < height; y += sampleStep) {
    for (let x = 0; x < width; x += sampleStep) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] < 128) continue;
      const p = [pixels[i], pixels[i + 1], pixels[i + 2]];
      if (x < width * 0.06 || x > width * 0.94 || y < height * 0.06 || y > height * 0.94) border.push(p);
      else px.push(p);
    }
  }
  if (!px.length && !border.length) return null;
  let bg = null;
  if (border.length) {
    const m = border.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]).map((v) => v / border.length);
    bg = rgbToHex({ r: m[0], g: m[1], b: m[2] });
  }
  let fg = bg ? px.filter((p) => deltaE(rgbToHex({ r: p[0], g: p[1], b: p[2] }), bg) > 10) : px;
  if (fg.length < px.length * 0.05) fg = px.length ? px : border;
  // deterministic k-means++-lite: seeds spread by luminance order
  const sorted = [...fg].sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  let cent = Array.from({ length: Math.min(k, sorted.length) }, (_, j) => sorted[Math.floor((j + 0.5) * sorted.length / Math.min(k, sorted.length))].slice());
  let assign = new Array(fg.length).fill(0);
  for (let it = 0; it < 8; it++) {
    for (let i = 0; i < fg.length; i++) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < cent.length; c++) {
        const d = (fg[i][0] - cent[c][0]) ** 2 + (fg[i][1] - cent[c][1]) ** 2 + (fg[i][2] - cent[c][2]) ** 2;
        if (d < bd) { bd = d; best = c; }
      }
      assign[i] = best;
    }
    const sum = cent.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < fg.length; i++) { const s = sum[assign[i]]; s[0] += fg[i][0]; s[1] += fg[i][1]; s[2] += fg[i][2]; s[3]++; }
    cent = sum.map((s, c) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : cent[c]));
  }
  const counts = cent.map(() => 0);
  for (const a of assign) counts[a]++;
  const top = counts.indexOf(Math.max(...counts));
  return rgbToHex({ r: cent[top][0], g: cent[top][1], b: cent[top][2] });
}

// Plain-English colour name for UI copy ("a navy top").
export function colorName(hex) {
  const { h, s, l } = rgbToHsl(hexToRgb(hex));
  if (l < 0.13) return 'black';
  if (l > 0.92) return 'white';
  if (s < 0.12) return l < 0.4 ? 'charcoal' : l < 0.7 ? 'grey' : 'light grey';
  if (s < 0.3 && h >= 20 && h < 55) return l < 0.45 ? 'brown' : 'beige';
  const names = [[15, 'red'], [40, 'orange'], [65, 'yellow'], [160, 'green'], [195, 'teal'], [250, 'blue'], [285, 'purple'], [330, 'pink'], [361, 'red']];
  let n = names.find(([lim]) => h < lim)[1];
  if (n === 'blue' && l < 0.32) n = 'navy';
  if (n === 'orange' && l < 0.4) n = 'brown';
  if (n === 'red' && l < 0.3) n = 'burgundy';
  return n;
}
