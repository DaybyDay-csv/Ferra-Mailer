# FERRA

Landing site for [ferra.es](https://ferra.es).

A static Cloudflare Pages project serving a "coming soon" page with an email-subscription form (Cloudflare Turnstile + KV-backed list), plus `/privacy` and `/terms` legal pages in English and Spanish.

## Structure

```
index.html                  # Landing page with subscription form + attribution beacon
assets/                     # Responsive looping background videos + posters
privacy.html                # Privacy policy (EN + ES, side-by-side)
terms.html                  # Terms of service (EN + ES, side-by-side)
functions/api/subscribe.js  # Pages Function: Turnstile, KV legacy + D1 with UTM attribution
functions/api/t.js          # Pages Function: anonymous first-party pageviews → D1
functions/api/admin/export.js # Pages Function: aggregated visits + subscribers (x-admin-key)
functions/go/[code].js      # Pages Function: tracked short links (/go/ig, /go/tt, /go/yt, /go/nl)
_headers                    # Static security headers for all pages
wrangler.jsonc              # Cloudflare Pages config (KV + D1 bindings)
```

## Environment

Set the following as a Cloudflare Pages secret (not in this repo):

- `TURNSTILE_SECRET` — Cloudflare Turnstile secret key (server-side)
- `EXPORT_KEY` — shared secret for `GET /api/admin/export` (header `x-admin-key`); ferra-portal keeps a copy in `~/stacks/ferra-portal/secrets/web-export-key`

The Turnstile **site key** is hardcoded in `index.html` — site keys are public by design and safe to expose.

The KV namespace `SUBSCRIBERS` and the D1 database `ANALYTICS` (`ferra-analytics`) are bound via `wrangler.jsonc`. To swap either, update its `id`/`database_id` there.

## Tracking & attribution (26-dic-2026)

- **Pageviews**: `index.html` reads `utm_source/medium/campaign/content` (first and last touch in `localStorage`, no cookies) and posts an anonymous beacon to `/api/t` after 2 s with the tab visible. D1 table `pageviews` stores `ts, dia (Europe/Madrid), path, utm_*, referrer_host, country, device, session_id, ua`; no IP is stored. Anti-bot: the script skips `navigator.webdriver`/`HeadlessChrome` and dedupes the same path in the same tab for 4 s; `/api/t` drops bot UAs, requests without `Accept-Language`/`Sec-Fetch-Site`, `automated:true`/`visible:false` payloads and bursts (same path+UTM+country+device+UA within 6 s).
- **Subscribers**: `/api/subscribe` keeps writing KV (`sub:<email>`) and also upserts D1 `subscribers` with first/last touch attribution, referrer host, landing path, country and consent version. Duplicates refresh last touch only.
- **Tracked links**: `/go/ig`, `/go/tt`, `/go/yt`, `/go/nl` redirect to `https://ferra.es/` with `utm_source`/`utm_medium`/`utm_campaign`; `/go/yt?c=<variant_key>` adds `utm_content` (the portal appends it to every YouTube Short description).
- **Portal sync**: `ferra-portal` (VM worker, every 10 min) pulls `GET /api/admin/export`, stores daily aggregates in SQLite and pushes new subscribers to Listmonk (`FERRA — Drop list`) through its API.

## Data

- KV `SUBSCRIBERS`: legacy `sub:<email>` records + `meta:count` counter.
- D1 `ferra-analytics`: `pageviews` and `subscribers` (source of truth for attribution).

## Local development

```sh
npm i -g wrangler
wrangler pages dev .
```

## Deploy

Push to `main`. Cloudflare Pages builds and deploys automatically.

## Data

Subscribers are stored at key `sub:<email>` in the `SUBSCRIBERS` KV namespace. A running counter is at `meta:count`.
