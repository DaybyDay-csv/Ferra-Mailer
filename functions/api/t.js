// Cloudflare Pages Function — POST /api/t
// First-party pageview tracking for ferra.es: stores path, UTM and referrer
// host in Cloudflare D1. No cookies, no raw IP, no personal data.
// Called with navigator.sendBeacon (text/plain) or fetch (application/json).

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

const BOT_PATTERN = /bot|crawler|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse/i;

export async function onRequestPost({ request, env }) {
  if (!env.ANALYTICS) return new Response(null, { status: 204 });

  const userAgent = request.headers.get("user-agent") || "";
  if (BOT_PATTERN.test(userAgent)) return new Response(null, { status: 204 });

  let body;
  try {
    const raw = await request.text();
    body = JSON.parse(raw);
  } catch {
    return jsonResponse({ ok: false, error: "bad_json" }, 400);
  }
  if (!body || typeof body !== "object") return jsonResponse({ ok: false, error: "bad_body" }, 400);

  const path = clean(body.path, 120) || "/";
  const now = new Date();
  try {
    await env.ANALYTICS.prepare(
      "INSERT INTO pageviews (ts, dia, path, utm_source, utm_medium, utm_campaign, " +
        "utm_content, referrer_host, country, device, session_id) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(
        now.toISOString(),
        madridDay(now),
        path.startsWith("/") ? path : "/" + path,
        clean(body.utm_source, 80),
        clean(body.utm_medium, 80),
        clean(body.utm_campaign, 80),
        clean(body.utm_content, 80),
        clean(body.referrer_host, 120),
        clean(request.cf?.country, 4) || null,
        clean(body.device, 16) || null,
        clean(body.session_id, 64)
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
