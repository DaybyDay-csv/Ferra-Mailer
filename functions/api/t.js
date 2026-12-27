// Cloudflare Pages Function — POST /api/t
// First-party pageview tracking for ferra.es: stores path, UTM, referrer host
// and User-Agent in Cloudflare D1. No cookies, no raw IP, no personal data.
// Called with navigator.sendBeacon (text/plain) or fetch (application/json).
//
// Anti-bot (27-dic-2026): expanded UA filter, rejects headless/automation
// clients flagged by the page (navigator.webdriver), requires browser-like
// headers (Accept-Language or Sec-Fetch-Site) and drops bursts: two pageviews
// with the same URL/UTM, country, device and UA within 6 seconds.

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function clean(value, maxLength) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().slice(0, maxLength);
  return text === "" ? null : text;
}

function madridDay(date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(date);
}

const BOT_PATTERN = /bot|crawler|crawl|spider|slurp|preview|facebookexternalhit|facebookcatalog|meta-externalagent|headless|phantom|selenium|puppeteer|playwright|lighthouse|pagespeed|gtmetrix|pingdom|uptime|statuscake|validator|scraper|curl|wget|python|httpx|aiohttp|go-http-client|okhttp|java\/|node-fetch|undici|axios|postman|insomnia|libwww|httpclient/i;

const BURST_WINDOW_MS = 6000;

export async function onRequestPost({ request, env }) {
  if (!env.ANALYTICS) return new Response(null, { status: 204 });

  const userAgent = (request.headers.get("user-agent") || "").trim();
  if (!userAgent || BOT_PATTERN.test(userAgent)) return new Response(null, { status: 204 });
  // Una petición de navegador real trae Accept-Language y/o Sec-Fetch-Site.
  if (!request.headers.get("accept-language") && !request.headers.get("sec-fetch-site")) {
    return new Response(null, { status: 204 });
  }

  let body;
  try {
    const raw = await request.text();
    body = JSON.parse(raw);
  } catch {
    return jsonResponse({ ok: false, error: "bad_json" }, 400);
  }
  if (!body || typeof body !== "object") return jsonResponse({ ok: false, error: "bad_body" }, 400);

  // El script marca los navegadores automatizados (navigator.webdriver) y las
  // pestañas ocultas; nunca cuentan como visita.
  if (body.automated === true || body.visible === false) return new Response(null, { status: 204 });

  const rawPath = clean(body.path, 120) || "/";
  const path = rawPath.startsWith("/") ? rawPath : "/" + rawPath;
  const source = clean(body.utm_source, 80);
  const medium = clean(body.utm_medium, 80);
  const campaign = clean(body.utm_campaign, 80);
  const content = clean(body.utm_content, 80);
  const referrerHost = clean(body.referrer_host, 120);
  const country = clean(request.cf?.country, 4) || null;
  const device = clean(body.device, 16) || null;
  const sessionId = clean(body.session_id, 64);
  const ua = userAgent.slice(0, 200);
  const now = new Date();
  const burstSince = new Date(now.getTime() - BURST_WINDOW_MS).toISOString();

  try {
    // Ráfaga: mismo path + UTM + país + dispositivo + UA en los últimos 6 s
    // (los validadores de enlaces suelen abrir el enlace dos veces seguidas).
    const dup = await env.ANALYTICS.prepare(
      "SELECT 1 AS x FROM pageviews WHERE ts >= ? AND path = ? " +
        "AND utm_source IS ? AND utm_medium IS ? AND utm_content IS ? " +
        "AND country IS ? AND device IS ? AND ua = ? LIMIT 1"
    )
      .bind(burstSince, path, source, medium, content, country, device, ua)
      .first();
    if (dup) return new Response(null, { status: 204 });

    await env.ANALYTICS.prepare(
      "INSERT INTO pageviews (ts, dia, path, utm_source, utm_medium, utm_campaign, " +
        "utm_content, referrer_host, country, device, session_id, ua) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(
        now.toISOString(),
        madridDay(now),
        path,
        source,
        medium,
        campaign,
        content,
        referrerHost,
        country,
        device,
        sessionId,
        ua
      )
      .run();
  } catch {
    // Tracking never blocks the page: swallow storage errors.
  }
  return new Response(null, { status: 204 });
}

export async function onRequestGet() {
  return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
}
