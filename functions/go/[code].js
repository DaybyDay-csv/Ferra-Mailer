// Cloudflare Pages Function — GET /go/:code
// Tracked short links for bios and descriptions:
//   /go/ig  → Instagram bio
//   /go/tt  → TikTok bio
//   /go/yt  → YouTube channel / Shorts descriptions (accepts ?c=<variant_key>)
//   /go/nl  → Newsletter
// Optional query params: c → utm_content, camp → utm_campaign, m → utm_medium.

const LINKS = {
  ig: { source: "instagram", medium: "bio", campaign: "organic" },
  tt: { source: "tiktok", medium: "bio", campaign: "organic" },
  yt: { source: "youtube", medium: "description", campaign: "organic" },
  nl: { source: "newsletter", medium: "email", campaign: "organic" },
};

function clean(value, maxLength) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().slice(0, maxLength);
  return text === "" ? null : text;
}

export async function onRequestGet({ request, params }) {
  const code = String(params.code || "").toLowerCase();
  const preset = LINKS[code];
  if (!preset) return Response.redirect("https://ferra.es/", 302);

  const incoming = new URL(request.url);
  const target = new URL("https://ferra.es/");
  target.searchParams.set("utm_source", preset.source);
  target.searchParams.set("utm_medium", clean(incoming.searchParams.get("m"), 40) || preset.medium);
  target.searchParams.set("utm_campaign", clean(incoming.searchParams.get("camp"), 60) || preset.campaign);
  const content = clean(incoming.searchParams.get("c"), 80);
  if (content) target.searchParams.set("utm_content", content);

  return new Response(null, {
    status: 302,
    headers: { location: target.toString(), "cache-control": "no-store" },
  });
}
