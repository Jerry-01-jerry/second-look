// Demo content: flat-lay garment illustrations generated from code (no third-party
// images, no trademarks) and an illustrated mannequin, so the app is fully explorable
// without uploading anything. Real use: shoppers photograph their own clothes.

const shade = (hex, f) => {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
  return `#${[n >> 16 & 255, n >> 8 & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, '0')).join('')}`;
};

const SHAPES = {
  tee: (c) => `<path d="M60 40 L100 25 Q120 45 140 25 L180 40 L210 90 L180 105 L170 85 L170 230 L70 230 L70 85 L60 105 L30 90 Z" fill="${c}" stroke="${shade(c, 0.7)}" stroke-width="3"/><path d="M100 25 Q120 50 140 25" fill="none" stroke="${shade(c, 0.6)}" stroke-width="4"/>`,
  shirt: (c) => `<path d="M60 40 L100 22 L120 40 L140 22 L180 40 L215 150 L190 158 L172 90 L172 232 L68 232 L68 90 L50 158 L25 150 Z" fill="${c}" stroke="${shade(c, 0.7)}" stroke-width="3"/><path d="M100 22 L120 55 L140 22" fill="none" stroke="${shade(c, 0.55)}" stroke-width="4"/><line x1="120" y1="55" x2="120" y2="232" stroke="${shade(c, 0.6)}" stroke-width="2"/>${[80, 115, 150, 185].map((y) => `<circle cx="126" cy="${y}" r="3" fill="${shade(c, 0.5)}"/>`).join('')}`,
  knit: (c) => `<path d="M58 42 L98 26 Q120 40 142 26 L182 42 L214 160 L188 166 L172 95 L174 230 L66 230 L68 95 L52 166 L26 160 Z" fill="${c}" stroke="${shade(c, 0.7)}" stroke-width="3"/>${[0, 1, 2, 3, 4, 5, 6].map((i) => `<line x1="${76 + i * 15}" y1="60" x2="${76 + i * 15}" y2="226" stroke="${shade(c, 0.85)}" stroke-width="3"/>`).join('')}<rect x="66" y="215" width="108" height="15" fill="${shade(c, 0.8)}"/>`,
  jeans: (c) => `<path d="M72 20 L168 20 L178 240 L130 240 L120 95 L110 240 L62 240 Z" fill="${c}" stroke="${shade(c, 0.7)}" stroke-width="3"/><rect x="72" y="20" width="96" height="16" fill="${shade(c, 0.8)}"/><path d="M80 36 Q92 60 108 40 M160 36 Q148 60 132 40" fill="none" stroke="${shade(c, 1.3)}" stroke-width="2"/>`,
  skirt: (c) => `<path d="M85 30 L155 30 L190 210 L50 210 Z" fill="${c}" stroke="${shade(c, 0.7)}" stroke-width="3"/><rect x="85" y="30" width="70" height="14" fill="${shade(c, 0.8)}"/>${[0, 1, 2, 3].map((i) => `<line x1="${100 + i * 13}" y1="44" x2="${78 + i * 28}" y2="208" stroke="${shade(c, 0.85)}" stroke-width="2"/>`).join('')}`,
  dress: (c) => `<path d="M95 20 L105 20 Q120 40 135 20 L145 20 L150 60 L140 100 L195 245 L45 245 L100 100 L90 60 Z" fill="${c}" stroke="${shade(c, 0.7)}" stroke-width="3"/><path d="M100 100 Q120 108 140 100" fill="none" stroke="${shade(c, 0.6)}" stroke-width="3"/>`,
  jacket: (c) => `<path d="M58 40 L100 22 L120 34 L140 22 L182 40 L214 175 L188 180 L174 100 L176 238 L64 238 L66 100 L52 180 L26 175 Z" fill="${c}" stroke="${shade(c, 0.65)}" stroke-width="3"/><path d="M100 22 L114 110 L120 238 M140 22 L126 110 L120 238" fill="none" stroke="${shade(c, 0.55)}" stroke-width="3"/><rect x="74" y="150" width="28" height="22" rx="3" fill="none" stroke="${shade(c, 0.6)}" stroke-width="2"/><rect x="138" y="150" width="28" height="22" rx="3" fill="none" stroke="${shade(c, 0.6)}" stroke-width="2"/>`,
};

export function garmentSvg(shape, color) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 260" width="480" height="520">${SHAPES[shape](color)}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const MANNEQUIN = (() => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400" width="600" height="800">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ece7df"/><stop offset="1" stop-color="#d9d2c7"/></linearGradient></defs>
  <rect width="300" height="400" fill="url(#bg)"/>
  <ellipse cx="150" cy="388" rx="70" ry="8" fill="#c5bdb0"/>
  <g fill="#cfc6b8" stroke="#a89f90" stroke-width="2">
    <circle cx="150" cy="52" r="24"/>
    <rect x="141" y="74" width="18" height="14"/>
    <path d="M100 92 Q150 80 200 92 L212 200 L196 204 L186 120 L186 196 L114 196 L114 120 L104 204 L88 200 Z"/>
    <path d="M114 192 L186 192 L184 380 L156 380 L150 236 L144 380 L116 380 Z"/>
  </g>
  <text x="150" y="20" text-anchor="middle" font-family="system-ui,sans-serif" font-size="11" fill="#7a7266">demo model (illustration)</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
})();

const item = (id, name, category, shape, color, extra = {}) => ({ id, name, category, color, image: garmentSvg(shape, color), demo: true, ...extra });

export function demoCloset() {
  return [
    item('c-white-tee', 'white tee', 'top', 'tee', '#f2f2ee', { photo: 'assets/live/white-tee.jpg' }),
    item('c-navy-knit', 'navy knit', 'top', 'knit', '#1f2f52'),
    item('c-stripe-shirt', 'sky oxford shirt', 'top', 'shirt', '#9cc3e6'),
    item('c-indigo-jeans', 'indigo jeans', 'bottom', 'jeans', '#2d3f6b', { photo: 'assets/live/indigo-jeans.jpg' }),
    item('c-black-jeans', 'black jeans', 'bottom', 'jeans', '#1d1d1f', { photo: 'assets/live/black-jeans.jpg' }),
    item('c-camel-skirt', 'camel midi skirt', 'bottom', 'skirt', '#b98a55'),
    item('c-denim-jacket', 'denim jacket', 'outer', 'jacket', '#5a7fae'),
  ];
}

// `photo`: a real-looking flat-lay used in live mode (Clothsy needs photos, not drawings).
// "Shop" items the shopper might be considering, chosen to show each verdict.
export function demoShop() {
  return [
    item('s-rust-overshirt', 'rust overshirt', 'outer', 'jacket', '#a4492a', { price: 49, photo: 'assets/live/rust-overshirt.jpg' }),
    item('s-navy-tee', 'navy crew tee', 'top', 'tee', '#22325a', { price: 18 }),
    item('s-olive-cargo', 'olive cargo trousers', 'bottom', 'jeans', '#5b6b3a', { price: 55 }),
    item('s-pink-shirt', 'hot pink satin shirt', 'top', 'shirt', '#e0218a', { price: 64 }),
    item('s-emerald-dress', 'emerald slip dress', 'dress', 'dress', '#1f7a55', { price: 79 }),
  ];
}
