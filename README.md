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

## Stripe Checkout e inventario

`/checkout/` consulta el inventario del portal. Cloudflare Pages fija el precio y el importe de envío en el servidor. El portal reserva el SKU antes de crear Stripe Checkout. Tras recibir el webhook firmado, vuelve a consultar a Stripe, coteja las líneas y registra el pedido pagado. En el portal se asigna la etiqueta física al registrar el envío.

La producción permanece cerrada hasta configurar `FERRA_CHECKOUT_MODE=live`, origen `https://ferra.es`, cuenta y clave restringida de Stripe, firma de webhook, acceso de servicio de Cloudflare para `/api/inventario/tienda/*`, token de inventario, tarifa de transporte y fiscalidad verificada. La configuración actual de la API admite una tarifa fija explícita mediante `FERRA_CHECKOUT_SHIPPING_CENTS`. La cotización dinámica de Packlink al comprador se activa como parte de su conexión comercial. Por defecto, el PVP previsto es de 4.500 céntimos. La apertura privada usa `FERRA_CHECKOUT_ACCESS_CODE`. Usa los secretos de Pages para credenciales y `FERRA_CHECKOUT_OPEN=public` únicamente al abrir la venta pública.

Suscribe el webhook de Stripe a `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `charge.updated` y `charge.refunded`. El portal importa reembolsos totales confirmados. Los parciales requieren conciliación operativa.

Usa `FERRA_CHECKOUT_MODE=test` con la clave de pruebas, un código de acceso, `stripe listen` y una base de inventario aislada en `FERRA_INVENTARIO_STRIPE_MODO=pruebas`. Las comisiones se toman de la transacción de saldo de Stripe. El coste de Packlink se incorpora en el portal al consultar la referencia real del envío contratado. El porte de pruebas de cero euros representa únicamente el escenario simulado.

El proyecto Git de Cloudflare Pages ejecuta `npm ci --omit=dev` para instalar el SDK de Stripe antes de empaquetar las funciones.
