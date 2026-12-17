/**
 * POST /api/site/lead — form leads from our own homeowner sites (first: hvacserviceline.com).
 *
 * Each of our sites is a publisher in the exchange, exactly like an outside traffic source: the lead goes through
 * the same /api/pub/ping -> /api/pub/post code, the same checks (ZIP, homeowner, TrustedForm, consent, opt-outs,
 * 30-day duplicate phone), and shows up in the Ping log and Lead Desk under its own publisher name.
 * The publisher row is created here on first use, in TEST mode (Demo/Test buyers only, nothing leaves our system).
 * Switch it to Live and map buyers in the console when a buyer for the category is ready.
 *
 * A lead that no buyer takes is still saved to the Lead Desk with its consent record, so nobody who asked for help is lost.
 * The consumer always sees the same thank-you; buyer outcomes are never shown on the site.
 */
import { onRequestPost as pubPing } from "../pub/ping.js";
import { onRequestPost as pubPost } from "../pub/post.js";
import { init, logLead } from "../../_lib/leadlog.js";

const SITES = {
  "hvacserviceline.com": { id: "own-hvacserviceline", name: "HVACServiceLine (own site)", verticals: "hvac" },
};
const host = (o) => { try { return new URL(o).hostname.replace(/^www\./, ""); } catch { return ""; } };
const siteOf = (o) => { const h = host(o); if (SITES[h]) return SITES[h];
  const m = h.match(/^(?:[a-z0-9-]+\.)?([a-z0-9-]+)\.pages\.dev$/); return m && SITES[m[1] + ".com"] ? { ...SITES[m[1] + ".com"], preview: true } : null; };
const S = (v, n = 200) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const H = (o) => ({ "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": siteOf(o) ? o : "https://hvacserviceline.com", "Vary": "Origin" });

export const onRequestOptions = ({ request }) => new Response(null, { headers: { ...H(request.headers.get("Origin") || ""), "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "POST" } });

async function ensurePublisher(db, site) {
  let pub = await db.prepare("SELECT * FROM publishers WHERE id=?1").bind(site.id).first();
  if (pub) return pub;
  const key = "own_" + crypto.randomUUID().replace(/-/g, "");
  await db.prepare(`INSERT OR IGNORE INTO publishers (id, name, email, key, mode, share, fixed, verticals, daily_cap, created, note)
    VALUES (?1, ?2, '', ?3, 'test', 1, 0, ?4, 0, ?5, 'Our own site form. Created automatically; switch to Live and map buyers in the console when ready.')`)
    .bind(site.id, site.name, key, site.verticals, Date.now()).run();
  return db.prepare("SELECT * FROM publishers WHERE id=?1").bind(site.id).first();
}

const call = async (fn, env, key, body) => {
  const req = new Request("https://internal/api/pub", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body) });
  const r = await fn({ request: req, env, waitUntil: () => {} });
  return r.json();
};

export async function onRequestPost({ request, env }) {
  const o = request.headers.get("Origin") || "", J = (x, s = 200) => new Response(JSON.stringify(x), { status: s, headers: H(o) });
  const site = siteOf(o);
  if (!site) return J({ error: "This form isn't connected yet." }, 403);
  if (!env.LEADS_DB) return J({ error: "Please try again shortly, or call us." }, 503);
  let d; try { d = await request.json(); } catch { return J({ error: "Invalid request." }, 400); }
  if (d.company_website) return J({ ok: true });                                     // honeypot
  if ((+d.elapsed_ms || 0) < 3000) return J({ error: "Please take a moment to review the form, then send it again." }, 400);

  const phone = S(d.phone, 30).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""), email = S(d.email, 254).toLowerCase(), zip = S(d.zip, 10).slice(0, 5);
  if (!S(d.first_name) || !S(d.last_name)) return J({ error: "Please enter your first and last name." }, 400);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(phone)) return J({ error: "Please enter a valid 10-digit US phone number." }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return J({ error: "Please enter a valid email address." }, 400);
  if (!/^\d{5}$/.test(zip)) return J({ error: "Please enter a valid 5-digit ZIP code." }, 400);
  if (!/\d/.test(S(d.address, 120)) || S(d.address, 120).length < 5) return J({ error: "Please enter the street address with the house number." }, 400);
  if (S(d.city, 60).length < 2) return J({ error: "Please enter the city." }, 400);
  if (d.homeowner !== "yes") return J({ error: "Please confirm you own the home, or call us instead." }, 400);
  if (d.consent !== "yes") return J({ error: "Please check the consent box so a local company can contact you." }, 400);

  const db = env.LEADS_DB; await init(db);
  const pub = await ensurePublisher(db, site);
  if (!pub) return J({ error: "Please try again shortly, or call us." }, 503);
  const ip = request.headers.get("CF-Connecting-IP") || "", ua = S(request.headers.get("User-Agent"), 400);
  const vertical = site.verticals.split(",")[0], page = S(d.page_url, 400);
  const ping = {
    vertical, zip, city: S(d.city, 60), homeowner: true, project: S(d.problem, 30) || "repair",
    trustedform_cert_url: S(d.xxTrustedFormCertUrl, 300), tcpa_consent_text: S(d.consent_text, 3000),
    landing_page_url: /^https?:\/\//.test(page) ? page : "https://" + host(o) + "/", ip_address: ip, user_agent: ua,
    sub_id: S(d.form_id || "form", 30) + (d.utm_campaign ? ":" + S(d.utm_campaign, 28) : ""), lead_created_at: new Date().toISOString(),
  };
  const contact = { first_name: S(d.first_name, 60), last_name: S(d.last_name, 60), phone, email, address: S(d.address, 120) };

  let p = {}, q = {};
  try { p = await call(pubPing, env, pub.key, ping); } catch (e) { p = { status: "error", reason: String(e).slice(0, 120) }; }
  if (p.status === "accepted") {
    try { q = await call(pubPost, env, pub.key, { ping_id: p.ping_id, ...contact, trustedform_cert_url: ping.trustedform_cert_url }); } catch (e) { q = { status: "error", reason: String(e).slice(0, 120) }; }
  }
  // no buyer took it at the ping: keep the request (with its consent record) for follow-up, never drop it
  if (p.status !== "accepted") {
    try {
      await logLead(env, { vertical, source_site: site.name + (site.preview ? " (preview)" : ""), lead_id: crypto.randomUUID(), ...contact, zip, project: ping.project, homeowner: "yes",
        city: ping.city, consent_text: ping.tcpa_consent_text, xxTrustedFormCertUrl: ping.trustedform_cert_url, landing_page: ping.landing_page_url, ip_address: ip, user_agent: ua,
        submitted_at: ping.lead_created_at, utm_source: S(d.utm_source, 200), utm_campaign: S(d.utm_campaign, 200), details: S(d.details, 1000) },
        { sold: false, attempts: [], reason: "not sold at ping: " + S(p.reason || p.status, 160) + " · follow up manually" },
        { test: pub.mode !== "live" ? 1 : 0, source: "own-site", publisher: pub.name });
    } catch (e) { console.log("site lead save", String(e)); }
  }
  return J({ ok: true, ref: p.ping_id || "", ...(pub.mode !== "live" ? { test: { ping: p.status, ping_reason: p.reason || "", post: q.status || "", post_reason: q.reason || "", payout: q.payout || p.payout || 0 } } : {}) });
}
