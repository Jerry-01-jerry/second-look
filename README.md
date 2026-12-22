# Second Look

**Before you buy it, try it on — with the clothes you already own.**

Second Look is a pre-purchase check for online clothes shopping, built on the [Clothsy AI try-on API](https://clothsyai.fabricvton.com/docs/api/) for HackTheFashion Global'26 (track: **Try-On Commerce**).

- **Live demo (demo mode, simulated try-ons):** https://second-look-tryon.netlify.app
- **Video with real Clothsy try-ons:** https://youtu.be/EAs1J8ZsfHg

The public demo deliberately runs in **demo mode**: the Clothsy key must stay server-side and private, and a public key would let anyone spend the credits. The video shows the same app in live mode against the real Clothsy API (real try-on calls, latencies and the "Under the hood" call log on screen).

Most try-on tools show you one item on your body. But whether something is a good buy depends on what's already in your wardrobe: does it go with anything? Do you already own its twin? Will you actually wear it? Second Look answers that first, then shows you wearing the item in your best real outfits.

## What it does

1. **Pick the item** you're considering (any product photo, name, price).
2. **Your closet**: photos of what you own (colour is detected from the photo; stays in your browser).
3. **Instant verdict, no credits spent**: *Worth it / Maybe / Think twice / Skip*, with reasons:
   - how many **new outfits** it creates with what you own (colour-harmony scoring in CIE Lab/HSL),
   - **near-duplicates** you already own (ΔE colour distance within the same category),
   - estimated **wears per year** and **cost per wear**.
4. **See yourself in the top outfits**: each outfit is dressed garment by garment with **chained Clothsy try-ons** (bottom → top → outer layer), each step wearing the previous result.

## How it uses the Clothsy API

- `POST /images` once for your photo and each garment (re-encoded JPEG ≤1600 px, metadata stripped); ids reused for 24 h.
- `POST /tryons` with `Idempotency-Key`, `consent: true` and the garment `title`; `GET /tryons/{id}` polled every 2.5 s; per-garment latency shown.
- **Chaining for whole outfits**: a result URL becomes the next step's `personImageUrl`. If Clothsy can't fetch it (`INVALID_IMAGE_URL` / `IMAGE_DOWNLOAD_FAILED`), the server re-hosts the result through `POST /images` and continues.
- **Credit-aware planning**: the app picks which outfits to render under a credit budget, prefers variety, and caches every outfit prefix (photo>jeans>tee…) so a layer is never paid for twice.
- Error-code handling per the docs: retries 429/500/502/503 with the same key and 1-2-4 s backoff, honours `Retry-After`, stays under 12 starts/minute, never retries 4xx, and gives a plain-language message for every documented code.
- Every result is captioned **"AI-generated try-on"** and has matching alt text, as the Clothsy AI-label guide asks.

## Architecture

```
browser (static app, no key)  ──/api/*──▶  proxy (Cloudflare Pages Function)  ──Bearer key──▶  Clothsy API
```

- `src/secondlook.js` — outfit engine (combinations, harmony, duplicates, verdict, render planning)
- `src/color.js` — dominant-colour extraction (background-aware k-means), Lab ΔE, harmony rules
- `src/clothsy.js` — API client (retries, polling, rate limiter, chaining, cache) + demo transport
- `server/proxy-core.js` — hardened proxy: 4 whitelisted routes, consent + idempotency required, re-host limited to Clothsy result URLs (no SSRF), daily credit budget, per-visitor cap, same-origin only
- `functions/api/[[path]].js` — Cloudflare Pages entry; `server/dev.mjs` — the same proxy locally

**Demo mode**: with no key on the server, the app runs fully with simulated try-ons (clearly stamped *SIMULATED PREVIEW*) through the same client code path.

## Run locally

```
node server/dev.mjs 8090                          # demo mode
CLOTHSY_API_KEY=… node server/dev.mjs 8090        # live try-ons (key from env)
FAKE_CLOTHSY=1 node server/dev.mjs 8090           # live code path against a local fake API
npm test                                          # unit + proxy tests
PLAYWRIGHT_PATH=…/node_modules/playwright node tests/browser.mjs   # end-to-end in Chromium
```

No dependencies to install; Node 18+.

## Deploy (Cloudflare Pages)

Project root = this folder, no build command, output directory `/`. Set the secret `CLOTHSY_API_KEY` (and optionally `DAILY_TRYON_BUDGET`, `VISITOR_TRYONS_PER_HOUR`, KV binding `BUDGET_KV`) in the Pages settings. The key never goes in the repo.

## Images

All model and garment photos in this project are **AI-generated** (no real person, no brands); see `assets/CREDITS.md`. Every try-on result is captioned "AI-generated try-on". The photos used for the live-mode recording are binary files served from the demo site rather than stored in this repo; fetch them with:

```
mkdir -p assets/live && for f in model-basics black-jeans indigo-jeans white-tee rust-overshirt; do curl -so assets/live/$f.jpg https://second-look-tryon.netlify.app/assets/live/$f.jpg; done
```

## Privacy

Your closet stays in your browser's local storage. Your photo is sent (to Clothsy, via the proxy) only after you tick the consent box and ask for try-ons; Clothsy deletes uploaded photos automatically within 35 days. Adults only.

## License

MIT
