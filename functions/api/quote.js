/**
 * POST /api/quote — smart quote form (/get-a-quote/) (RingaRoofer roofing, BathVisionary bathroom).
 * Validates + bot-checks the lead, then sends it to your ping tree and/or email. Configure in Cloudflare Pages →
 * Settings → Variables and Secrets (no code changes needed when the buyer's spec arrives):
 *   QUOTE_POST_URL     ping tree / lead platform POST URL (required to sell leads)
 *   QUOTE_POST_FORMAT  "json" (default) or "form" (application/x-www-form-urlencoded)
 *   QUOTE_FIELD_MAP    optional JSON renaming our fields to theirs, e.g. {"first_name":"FirstName","phone":"Phone","xxTrustedFormCertUrl":"TrustedFormURL"}
 *   QUOTE_EXTRA        optional JSON of fixed fields the platform needs, e.g. {"lp_campaign_id":"123","lp_campaign_key":"abc"}
 *   QUOTE_TEST         "1" adds test=1 to every post (for buyer testing)
 *   RESEND_API_KEY + LEAD_EMAIL_TO (+ LEAD_EMAIL_FROM)  email copy of every lead
 *   SBB_USER + SBB_PASS (+ SBB_SRC, SBB_PUB_ID, SBB_LIVE, SBB_MIN_PRICE)  LoanBright/SBBnet roofing ping-post (see functions/_lib/sbb.js)
 *   LEADS              optional KV binding: keeps a 90-day backup log of every lead + the platform's response
 */
import { formGuard } from "../_lib/ratelimit.js";
import { zipPlace } from "../_lib/sbb.js";
import { sell, loadModes, BUYERS } from "../_lib/buyers.js";
import { logLead, sourceOf } from "../_lib/leadlog.js";
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const S = (v, n = 120) => String(v == null ? "" : v).trim().slice(0, n);
const ALLOWED = /^https:\/\/(www\.)?(ringaroofer|bathvisionary|mylocalwindowspro)\.com$|\.pages\.dev$/;

// Cross-site forms (bathvisionary.com hero form posts to api.homeproradar.com/api/quote): answer CORS for allowed origins only.
const cors = (o) => (o && ALLOWED.test(o) ? { "Access-Control-Allow-Origin": o, "Vary": "Origin" } : {});
export const onRequestOptions = ({ request }) => new Response(null, { headers: { ...cors(request.headers.get("Origin") || ""), "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "POST" } });
export async function onRequestPost(ctx) {
  const r = await handle(ctx), c = cors(ctx.request.headers.get("Origin") || "");
  if (!c["Access-Control-Allow-Origin"]) return r;
  const h = new Headers(r.headers); for (const [k, v] of Object.entries(c)) h.set(k, v);
  return new Response(r.body, { status: r.status, headers: h });
}
async function handle({ request, env }) {
  const origin = request.headers.get("Origin") || "";
  if (origin && !ALLOWED.test(origin)) return J({ error: "origin" }, 403);
  { const g = await formGuard(request, env, "quote", { perMin: 2, perHour: 4, perDay: 8 }); if (g) return J({ error: g.error }, g.status); }
  let d; try { d = await request.json(); } catch { return J({ error: "bad request" }, 400); }
  if (d.website) return J({ ok: true });                                  // honeypot
  if ((+d.elapsed_ms || 0) < 4000) return J({ error: "too fast" }, 400);  // humans need > 4s for 3 steps
  const phone = S(d.phone).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(phone) || /^(\d)\1{9}$/.test(phone)) return J({ error: "phone" }, 400);
  if (!/^\d{5}$/.test(S(d.zip))) return J({ error: "zip" }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(S(d.email))) return J({ error: "email" }, 400);
  if (d.consent !== "yes") return J({ error: "consent" }, 400);
  if (!S(d.first_name) || !S(d.last_name)) return J({ error: "missing" }, 400);
  if (S(d.vertical, 20) === "roofing" && !/\d/.test(S(d.address, 120))) return J({ error: "address" }, 400);   // LoanBright requires Property_Address on post
  const host = new URL(request.url).hostname.replace(/^www\./, "");
  const lead = {
    vertical: S(d.vertical, 20), source_site: host, first_name: S(d.first_name, 60), last_name: S(d.last_name, 60), phone, email: S(d.email).toLowerCase(),
    address: S(d.address, 120), city: S(d.city, 60), state: S(d.state, 2).toUpperCase(), zip: S(d.zip, 5),
    homeowner: S(d.homeowner, 10), project: S(d.project, 60), material: S(d.material, 60), property_type: S(d.property_type, 40), timeframe: S(d.timeframe, 40),
    stories: S(d.stories, 20), universal_leadid: S(d.universal_leadid, 100), lead_id: crypto.randomUUID(), xxTrustedFormCertUrl: S(d.xxTrustedFormCertUrl, 300), consent: "yes", consent_text: S(d.consent_text, 2000),
    landing_page: S(d.page, 400), ip_address: request.headers.get("CF-Connecting-IP") || "", user_agent: S(request.headers.get("User-Agent"), 300),
    submitted_at: new Date().toISOString(),
  };
  for (const k of ["gclid", "gbraid", "wbraid", "msclkid", "fbclid", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]) if (d[k]) lead[k] = S(d[k], 200);

  const jobs = [], log = { lead, platform: null, sbb: null };
  lead.source = sourceOf(lead);
  lead.windows_count = S(d.windows_count, 3); lead.timeframe = lead.timeframe || S(d.timeframe, 40);
  let sale = null;
  {   // auction across every connected buyer for this vertical (functions/_lib/buyers.js)
    if (!lead.city || !lead.state) { const pl = await zipPlace(lead.zip); if (pl) { lead.city = lead.city || pl.city; lead.state = lead.state || pl.state; } }
    // Real homeowners go only to LIVE buyers once any buyer for this category is live; the /preview/ page always stays on test buyers.
    const modes = await loadModes(env), preview = /\/preview\//.test(lead.landing_page || "");
    const anyLiveBuyer = BUYERS.some((b) => b.verticals.includes(lead.vertical) && b.configured(env) && modes[b.id] === "live");
    // Real homeowner data never goes to a buyer's TEST server: with no live buyer yet, the lead is logged and the visitor is offered Thumbtack + our phone line.
    // Until a buyer is LIVE, real form leads run through the internal Demo Buyer: full ping/post logged, nothing leaves our system, nothing billed.
    const opts = preview ? { modes, testOnly: true } : anyLiveBuyer ? { modes, liveOnly: true } : { modes, only: "demo", testOnly: true, demo: true };
    if (!preview && !anyLiveBuyer) lead.no_live_buyer = 1;
    if (/^yes$/i.test(lead.homeowner || "")) jobs.push(sell(env, lead, opts.only || null, opts).then((r) => { sale = r; log.sbb = r; return r.attempts.some((a) => a.stage !== "skip"); }));
  }
  if (env.QUOTE_POST_URL) {
    let map = {}, extra = {}; try { map = JSON.parse(env.QUOTE_FIELD_MAP || "{}"); } catch {} try { extra = JSON.parse(env.QUOTE_EXTRA || "{}"); } catch {}
    const out = { ...extra }; for (const [k, v] of Object.entries(lead)) out[map[k] || k] = v; if (env.QUOTE_TEST === "1") out.test = 1;
    const form = (env.QUOTE_POST_FORMAT || "json").toLowerCase() === "form";
    jobs.push(fetch(env.QUOTE_POST_URL, { method: "POST", headers: { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json", Accept: "application/json, text/plain, */*" },
      body: form ? new URLSearchParams(out).toString() : JSON.stringify(out) })
      .then(async (r) => { log.platform = { status: r.status, body: (await r.text()).slice(0, 2000) }; return r.ok; }).catch((e) => { log.platform = { error: String(e) }; return false; }));
  }
  if (env.RESEND_API_KEY && env.LEAD_EMAIL_TO) {
    const rows = Object.entries(lead).map(([k, v]) => `<tr><td><b>${k}</b></td><td>${String(v).replace(/[<>&]/g, "")}</td></tr>`).join("");
    jobs.push(fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.LEAD_EMAIL_FROM || `Leads <leads@${host}>`, to: env.LEAD_EMAIL_TO.split(","), subject: `New ${lead.vertical} lead · ${lead.zip} · ${lead.project}`, html: `<table>${rows}</table>` }) })
      .then((r) => r.ok).catch(() => false));
  }
  if (!jobs.length) { await logLead(env, lead, null, { test: true }); return J({ ok: true, matched: false }); }   // e.g. renters: saved, not sold
  const res = await Promise.allSettled(jobs);
  const anyLive = !!(sale && sale.attempts.some((a) => a.live && a.stage !== "skip"));
  const logged = await logLead(env, lead, sale, { test: sale && sale.sold ? !sale.live : !anyLive });
  if (env.LEADS) { try { await env.LEADS.put(`lead:${lead.submitted_at}:${phone}`, JSON.stringify(log), { expirationTtl: 90 * 86400 }); } catch {} }
  const matched = !!(sale && sale.sold && sale.live);   // only a LIVE buyer means a roofer will actually call
  return (res.some((r) => r.status === "fulfilled" && r.value) || logged) ? J({ ok: true, matched }) : J({ error: "delivery" }, 502);
}
