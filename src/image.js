// Browser-only image helpers: load, downscale + re-encode to JPEG (drops EXIF/GPS, keeps
// uploads under Clothsy's 4 MB limit), read pixels, and the demo-mode try-on compositor.
import { dominantColor } from './color.js';

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('could not load image'));
    img.src = src;
  });
}

export const fileToDataUrl = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });

// Resize so the long side is <= maxSide and re-encode as JPEG. Returns { blob, dataUrl }.
export async function normalizePhoto(src, { maxSide = 1600, quality = 0.88 } = {}) {
  const img = await loadImage(src);
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); // flatten PNG transparency
  g.drawImage(img, 0, 0, w, h);
  let q = quality, blob;
  do { blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q)); q -= 0.1; } while (blob.size > 3.8 * 1024 * 1024 && q > 0.4);
  return { blob, dataUrl: c.toDataURL('image/jpeg', Math.max(q, 0.5)), width: w, height: h };
}

export async function detectColor(src) {
  const img = await loadImage(src);
  const s = 96 / Math.max(img.naturalWidth, img.naturalHeight);
  const w = Math.max(8, Math.round(img.naturalWidth * s)), h = Math.max(8, Math.round(img.naturalHeight * s));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  return dominantColor(g.getImageData(0, 0, w, h).data, w, h);
}

// Where each garment type sits on a standing, front-facing 3:4 photo (fractions of w/h).
const REGION = {
  top: { x: 0.27, y: 0.2, w: 0.46, h: 0.3 },
  outer: { x: 0.22, y: 0.18, w: 0.56, h: 0.36 },
  bottom: { x: 0.31, y: 0.47, w: 0.38, h: 0.43 },
  dress: { x: 0.27, y: 0.2, w: 0.46, h: 0.58 },
};

// Demo-mode "try-on": paints the garment over the right body region so the whole flow can
// be explored without an API key. Clearly stamped as a simulation — never shown as AI output.
export async function simulateTryOn(personSrc, garmentSrc, title = '', category = guessCategory(title)) {
  const [p, gImg] = await Promise.all([loadImage(personSrc), loadImage(garmentSrc)]);
  const W = 600, H = 800;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const s = Math.max(W / p.naturalWidth, H / p.naturalHeight);
  g.drawImage(p, (W - p.naturalWidth * s) / 2, (H - p.naturalHeight * s) / 2, p.naturalWidth * s, p.naturalHeight * s);
  const r = REGION[category] || REGION.top;
  const rw = r.w * W, rh = r.h * H;
  const gs = Math.min(rw / gImg.naturalWidth, rh / gImg.naturalHeight) * 1.05;
  const gw = gImg.naturalWidth * gs, gh = gImg.naturalHeight * gs;
  g.save();
  g.shadowColor = 'rgba(0,0,0,.25)'; g.shadowBlur = 12;
  g.drawImage(gImg, r.x * W + (rw - gw) / 2, r.y * H + (rh - gh) / 2, gw, gh);
  g.restore();
  g.fillStyle = 'rgba(17,17,17,.78)'; g.fillRect(0, H - 34, W, 34);
  g.fillStyle = '#fff'; g.font = '600 15px system-ui, sans-serif';
  g.fillText('SIMULATED PREVIEW · demo mode (no API key)', 14, H - 12);
  return c.toDataURL('image/jpeg', 0.9);
}

export function guessCategory(title = '') {
  const t = title.toLowerCase();
  if (/dress|jumpsuit|romper/.test(t)) return 'dress';
  if (/jacket|coat|blazer|overshirt|cardigan|hoodie/.test(t)) return 'outer';
  if (/jean|trouser|pant|skirt|short|cargo|chino/.test(t)) return 'bottom';
  return 'top';
}
