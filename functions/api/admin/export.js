// Cloudflare Pages Function — GET /api/admin/export?since=YYYY-MM-DD
// Authenticated with the x-admin-key header (secret EXPORT_KEY).
// Returns aggregated web visits by day/dimension and the subscriber list with
// attribution so ferra-portal can sync them into Listmonk and its dashboard.

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function rows(db, sql, ...params) {
  const result = await db.prepare(sql).bind(...params).all();
  return result?.results || [];
}

function defaultSince() {
  const date = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(date);
}

const DIMENSIONS = [
  ["source", "COALESCE(NULLIF(utm_source, ''), 'directo')"],
  ["medium", "COALESCE(NULLIF(utm_medium, ''), 'directo')"],
  ["campaign", "COALESCE(NULLIF(utm_campaign, ''), '(sin campaña)')"],
  ["content", "COALESCE(NULLIF(utm_content, ''), '(sin contenido)')"],
  ["path", "COALESCE(NULLIF(path, ''), '/')"],
  ["referrer", "COALESCE(NULLIF(referrer_host, ''), 'directo')"],
];

export async function onRequestGet({ request, env }) {
  if (!env.EXPORT_KEY) return jsonResponse({ ok: false, error: "export_unconfigured" }, 500);
  const supplied = request.headers.get("x-admin-key") || "";
  if (supplied !== env.EXPORT_KEY) return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  if (!env.ANALYTICS) return jsonResponse({ ok: false, error: "storage_unconfigured" }, 500);

  const url = new URL(request.url);
  const sinceParam = url.searchParams.get("since") || "";
  const since = /^\d{4}-\d{2}-\d{2}$/.test(sinceParam) ? sinceParam : defaultSince();

  try {
    const web = [];
    const daily = await rows(
      env.ANALYTICS,
      "SELECT dia, COUNT(*) AS visitas, COUNT(DISTINCT session_id) AS sesiones " +
        "FROM pageviews WHERE dia >= ? GROUP BY dia ORDER BY dia",
      since
    );
    for (const row of daily) {
      web.push({
        dia: row.dia,
        dimension: "total",
        valor: "",
        visitas: Number(row.visitas) || 0,
        sesiones: Number(row.sesiones) || 0,
      });
    }
    for (const [dimension, expression] of DIMENSIONS) {
      const grouped = await rows(
        env.ANALYTICS,
        `SELECT dia, ${expression} AS valor, COUNT(*) AS visitas, ` +
          "COUNT(DISTINCT session_id) AS sesiones " +
          `FROM pageviews WHERE dia >= ? GROUP BY dia, ${expression} ORDER BY dia`,
        since
      );
      for (const row of grouped) {
        web.push({
          dia: row.dia,
          dimension,
          valor: String(row.valor ?? ""),
          visitas: Number(row.visitas) || 0,
          sesiones: Number(row.sesiones) || 0,
        });
      }
    }
    const suscriptores = await rows(
      env.ANALYTICS,
      "SELECT email, created_at, first_source, first_medium, first_campaign, " +
        "first_content, last_source, last_medium, last_campaign, last_content, " +
        "referrer_host, landing_path, country, origin " +
        "FROM subscribers ORDER BY created_at, id"
    );
    return jsonResponse({
      ok: true,
      ahora: new Date().toISOString(),
      desde: since,
      web,
      suscriptores,
    });
  } catch {
    return jsonResponse({ ok: false, error: "query_failed" }, 500);
  }
}
