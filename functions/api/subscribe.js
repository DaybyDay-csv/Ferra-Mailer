// Cloudflare Pages Function — POST /api/subscribe
// Validates Turnstile, stores the email in KV (legacy compatibility) and in
// D1 with its first/last touch attribution (UTM + referrer). ferra-portal
// syncs new D1 subscribers into Listmonk automatically.

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const CONSENT_VERSION = "2026-12-26-v1";

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function isValidEmail(email) {
  return typeof email === "string"
    && email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function clean(value, maxLength) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().slice(0, maxLength);
  return text === "" ? null : text;
}

async function verifyTurnstile(token, ip, secret) {
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const res = await fetch(TURNSTILE_VERIFY_URL, { method: "POST", body: form });
  if (!res.ok) return false;
  const data = await res.json().catch(() => ({}));
  return data.success === true;
}

function normalizeAttribution(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  return {
    first_source: clean(source.first_source, 80),
    first_medium: clean(source.first_medium, 80),
    first_campaign: clean(source.first_campaign, 80),
    first_content: clean(source.first_content, 80),
    last_source: clean(source.last_source, 80),
    last_medium: clean(source.last_medium, 80),
    last_campaign: clean(source.last_campaign, 80),
    last_content: clean(source.last_content, 80),
    referrer_host: clean(source.referrer_host, 120),
    landing_path: clean(source.landing_path, 120),
  };
}

async function saveSubscriber(env, email, attribution, country, nowIso) {
  if (!env.ANALYTICS) return true;
  try {
    await env.ANALYTICS.prepare(
      "INSERT INTO subscribers (email, created_at, first_source, first_medium, " +
        "first_campaign, first_content, last_source, last_medium, last_campaign, " +
        "last_content, referrer_host, landing_path, country, origin, consent_at, consent_version) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'web', ?, ?) " +
        "ON CONFLICT(email) DO UPDATE SET " +
        "last_source = COALESCE(excluded.last_source, subscribers.last_source), " +
        "last_medium = COALESCE(excluded.last_medium, subscribers.last_medium), " +
        "last_campaign = COALESCE(excluded.last_campaign, subscribers.last_campaign), " +
        "last_content = COALESCE(excluded.last_content, subscribers.last_content), " +
        "referrer_host = COALESCE(subscribers.referrer_host, excluded.referrer_host), " +
        "landing_path = COALESCE(subscribers.landing_path, excluded.landing_path), " +
        "country = COALESCE(subscribers.country, excluded.country)"
    )
      .bind(
        email,
        nowIso,
        attribution.first_source,
        attribution.first_medium,
        attribution.first_campaign,
        attribution.first_content,
        attribution.last_source,
        attribution.last_medium,
        attribution.last_campaign,
        attribution.last_content,
        attribution.referrer_host,
        attribution.landing_path,
        clean(country, 4) || null,
        nowIso,
        CONSENT_VERSION
      )
      .run();
    return true;
  } catch {
    return false;
  }
}

export async function onRequestPost({ request, env }) {
  if (!env.SUBSCRIBERS && !env.ANALYTICS) {
    return jsonResponse({ ok: false, error: "storage_unconfigured" }, 500);
  }
  if (!env.TURNSTILE_SECRET) {
    return jsonResponse({ ok: false, error: "turnstile_unconfigured" }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "bad_json" }, 400);
  }

  const email = (body?.email || "").trim().toLowerCase();
  const token = body?.turnstileToken || "";
  const honeypot = (body?.company || "").trim();

  if (honeypot) return jsonResponse({ ok: false, error: "spam" }, 400);
  if (!isValidEmail(email)) return jsonResponse({ ok: false, error: "invalid_email" }, 400);
  if (!token) return jsonResponse({ ok: false, error: "missing_turnstile" }, 400);

  const ip = request.headers.get("cf-connecting-ip") || "";
  const ok = await verifyTurnstile(token, ip, env.TURNSTILE_SECRET);
  if (!ok) return jsonResponse({ ok: false, error: "turnstile" }, 400);

  const attribution = normalizeAttribution(body?.attribution);
  const country = request.cf?.country || null;
  const nowIso = new Date().toISOString();

  let duplicate = false;
  let kvStored = false;
  if (env.SUBSCRIBERS) {
    try {
      const key = `sub:${email}`;
      const existing = await env.SUBSCRIBERS.get(key);
      if (existing) {
        duplicate = true;
        kvStored = true;
      } else {
        const record = {
          email,
          createdAt: nowIso,
          ip: ip || null,
          ua: request.headers.get("user-agent") || null,
          country,
          attribution,
        };
        await env.SUBSCRIBERS.put(key, JSON.stringify(record));
        await env.SUBSCRIBERS.put(
          "meta:count",
          String(Number(await env.SUBSCRIBERS.get("meta:count") || 0) + 1)
        );
        kvStored = true;
      }
    } catch {
      kvStored = false;
    }
  }

  // D1 is the attribution source of truth; a duplicate only refreshes last touch.
  const d1Stored = await saveSubscriber(env, email, attribution, country, nowIso);
  if (!kvStored && !d1Stored) {
    return jsonResponse({ ok: false, error: "storage_failed" }, 500);
  }
  if (duplicate) return jsonResponse({ ok: true, error: "duplicate" });
  return jsonResponse({ ok: true });
}

export async function onRequestGet() {
  return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
}
