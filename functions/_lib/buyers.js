/**
 * Lead buyers + auction. Every buyer has the same shape:
 *   id, name, verticals, configured(env), live(env), eligible(lead) -> "" or reason,
 *   ping(env, lead) -> { ok, price, token, status, error, req, raw },  post(env, lead, ping) -> { ok, price, status, error, req, raw }
 * sell() pings every eligible buyer at once, posts to the best price, and falls back to the next best if a post is rejected.
 * All keys come from Cloudflare secrets. Each buyer has its own test/live switch:
 *   LoanBright  SBB_USER, SBB_PASS, SBB_SRC, SBB_PUB_ID, SBB_LIVE=1
 *   Connatria   CONNATRIA_KEY, CONNATRIA_OFFER_ID, CONNATRIA_SOURCE_ID, CONNATRIA_LIVE=1
 *   Alpine      ALPINE_KEY, ALPINE_CAMPAIGN, ALPINE_LIVE=1, ALPINE_ROOFING=1 (also send roofing)
 *   Any buyer   <ID>_MIN_PRICE (e.g. LOANBRIGHT_MIN_PRICE=20). Pause / Test / Live is set on the dashboard (settings table), env flags are the fallback.
 */
import { roofFields, parseXml, BEST_TIME } from "./sbb.js";

const T = 12000, PING_T = 6000;   // a publisher waits on our ping answer, so buyer pings get 6 s; posts get 12 s
async function jfetch(url, opt) {
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(T) });
  const raw = await r.text(); let j = null; try { j = JSON.parse(raw); } catch {}
  return { http: r.status, raw: raw.slice(0, 2000), j };
}
const isRepair = (p) => /repair|leak|storm|hail/i.test(String(p || ""));
const isNewRoof = (p) => /new roof/i.test(String(p || ""));

// ------------------------------------------------------------------ LoanBright (SBBnet) — roofing
const LB_URL = { test: "https://uat.sbbnetinc.com/rest/api/roofing/submit-inquiry", live: "https://live.sbbnetinc.com/rest/api/roofing/submit-inquiry" };
const loanbright = {
  id: "loanbright", name: "LoanBright", verticals: ["roofing"],
  configured: (e) => !!(e.SBB_USER && e.SBB_PASS), live: (e) => e.SBB_LIVE === "1",
  eligible: (l) => (!l.city || !l.state ? "no city/state" : ""),   // street address is checked at post (form + publisher API require it for roofing)
  base(e, l) {
    return { API_Action: "pingPostLead", TYPE: "16", Return_Best_Price: 1, SRC: this.live(e) ? (e.SBB_SRC || "Test") : "Test", Pub_ID: (e.SBB_PUB_ID || "TLH-RR") + (l.pub_id ? "-" + l.pub_id.replace(/^pub_/, "") : ""),   // one Pub_ID per traffic source so LoanBright can price each
      Sub_ID: String(l.sub_id || l.utm_campaign || "").slice(0, 100),
      IP_Address: l.ip_address || "", Property_City: l.city, Property_State: l.state, Property_Zip: l.zip, Property_Owner: "Yes", Best_Time_To_Call: BEST_TIME(l.best_time_to_call),
      Landing_Page: String(l.landing_page || "").slice(0, 100), ...roofFields(l.material, l.project) };
  },
  async send(e, body) {
    const r = await fetch(this.live(e) ? LB_URL.live : LB_URL.test, { method: "POST", signal: AbortSignal.timeout(body.Mode === "ping" ? PING_T : T),
      headers: { Authorization: "Basic " + btoa(`${e.SBB_USER}:${e.SBB_PASS}`), "Content-Type": "application/json", Accept: "application/xml, */*" }, body: JSON.stringify({ Request: body }) });
    const raw = await r.text(); return { ...parseXml(raw), raw: raw.trim().slice(0, 2000), req: body };
  },
  async ping(e, l) {
    const x = await this.send(e, { ...this.base(e, l), Mode: "ping", Lead_Cost: "0", NoSale: "Yes", Universal_Lead_ID: l.universal_leadid || "", Active_Prospect_URL: l.xxTrustedFormCertUrl || "" });
    return { ok: x.ok && !!x.id, price: x.price, token: x.id, status: x.status, error: x.error, req: x.req, raw: x.raw };
  },
  async post(e, l, p) {
    const x = await this.send(e, { ...this.base(e, l), Mode: "post", Lead_ID: p.token, Lead_Cost: "1", NoSale: "No",
      First_Name: l.first_name, Last_Name: l.last_name, Email: l.email, Primary_Phone: l.phone, Property_Address: l.address || "",
      Universal_Lead_ID: l.universal_leadid || "", Active_Prospect_URL: l.xxTrustedFormCertUrl || "",
      Tcpa_Language: String(l.consent_text || "").replace(/\s+/g, " ").slice(0, 255), vendor_lead_id: l.lead_id || "",
      Comments: [l.project, l.timeframe && "Timing: " + l.timeframe].filter(Boolean).join(" · ").slice(0, 255) });
    return { ok: /^accepted$/i.test(x.status), price: x.price || p.price, status: x.status, error: x.error, req: x.req, raw: x.raw };
  },
};

// ------------------------------------------------------------------ Connatria (Standard Information) — roofing, new/replace only
const CN = { test: ["https://exchange.standardinformation.io/ping_test", "https://exchange.standardinformation.io/post_test"],
             live: ["https://exchange.standardinformation.io/ping", "https://exchange.standardinformation.io/post"] };
const connatria = {
  id: "connatria", name: "Connatria", verticals: ["roofing"],
  configured: (e) => !!e.CONNATRIA_KEY, live: (e) => e.CONNATRIA_LIVE === "1",
  eligible: (l) => (isRepair(l.project) ? "buys new/replacement roofs only" : ""),
  body(e, l, full) {
    const contact = { city: l.city || "", state: l.state || "", zip_code: l.zip, ip_address: l.ip_address || "" };
    if (full) Object.assign(contact, { first_name: l.first_name, last_name: l.last_name, email: l.email, phone: l.phone, address: l.address || "" });
    return { data: { subid_1: l.source_site || "", subid_2: l.source || "", subid_3: l.lead_id || "", own_property: "yes", roof_project_type: isNewRoof(l.project) ? "new" : "replace" },
      meta: { offer_id: e.CONNATRIA_OFFER_ID || "", source_id: e.CONNATRIA_SOURCE_ID || "", user_agent: l.user_agent || "", lead_id_code: l.universal_leadid || "",
        landing_page_url: l.landing_page || "", tcpa_consent_text: String(l.consent_text || "").replace(/\s+/g, " "), originally_created: l.submitted_at || new Date().toISOString(),
        trusted_form_cert_url: l.xxTrustedFormCertUrl || "" },
      contact };
  },
  async call(e, i, body) {
    const u = (this.live(e) ? CN.live : CN.test)[i];
    const x = await jfetch(u, { method: "POST", headers: { Authorization: `Bearer ${e.CONNATRIA_KEY}`, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
    const j = x.j || {}; const err = j.errors ? (typeof j.errors === "string" ? j.errors : JSON.stringify(j.errors)) : (x.http >= 400 ? `HTTP ${x.http}` : "");
    return { j, raw: x.raw, req: body, ok: String(j.status).toLowerCase() === "success", price: parseFloat(j.price) || 0, status: j.status || `HTTP ${x.http}`, error: err };
  },
  async ping(e, l) { const x = await this.call(e, 0, this.body(e, l, false)); return { ok: x.ok, price: x.price, token: x.j.auth_code || "", status: x.status, error: x.error, req: x.req, raw: x.raw }; },
  async post(e, l, p) { const b = { ...this.body(e, l, true), auth_code: p.token }; const x = await this.call(e, 1, b); return { ok: x.ok, price: x.price || p.price, status: x.status, error: x.error, req: x.req, raw: x.raw }; },
};

// ------------------------------------------------------------------ Alpine Digital Group (adgtrax) — windows (+ roofing when ALPINE_ROOFING=1)
const AL_URL = "https://adgtrax.com/submit/home-improvement";
const TIMEFRAME = { emergency: 1, immediately: 1, flexible: 2, "within 1 week": 3, "1-2 weeks": 4, "more than 2 weeks": 5, "within 1-3 months": 5, "just planning": 5 };
const alpine = {
  id: "alpine", name: "Alpine Digital", verticals: ["windows", "roofing"],
  configured: (e) => !!(e.ALPINE_KEY && e.ALPINE_CAMPAIGN), live: (e) => e.ALPINE_LIVE === "1",
  eligible(l, e) {
    if (l.vertical === "roofing" && (!e || e.ALPINE_ROOFING !== "1")) return "roofing not switched on for Alpine";
    return "";
  },
  projectType(l) {
    if (l.vertical === "windows") return isRepair(l.project) ? 12 : 4;
    return isRepair(l.project) ? 6 : 14;
  },
  body(e, l, method, extra) {
    const b = { product: "Home Improvement", method, campaignId: e.ALPINE_CAMPAIGN, key: e.ALPINE_KEY, projectType: this.projectType(l),
      timeframe: TIMEFRAME[String(l.timeframe || "").toLowerCase()] || (isRepair(l.project) ? 3 : 2),
      residential: true, homeowner: true, firstName: l.first_name, lastName: l.last_name, city: l.city || "", state: l.state || "", zipCode: l.zip,
      leadId: l.universal_leadid || "", xxTrustedFormCertUrl: l.xxTrustedFormCertUrl || "", consentLang: String(l.consent_text || "").replace(/\s+/g, " "),
      sourceIP: l.ip_address || "", userAgent: l.user_agent || "", leadBornOnDateTime: l.submitted_at || new Date().toISOString(),
      submissionURL: l.landing_page || "", s1: "TLH", s2: `${l.source_site || ""}|${l.source || ""}`.slice(0, 80), mobile: /Mobi|Android|iPhone/i.test(l.user_agent || ""), test: !this.live(e) };
    if (l.vertical === "windows" && +l.windows_count >= 1) b.windows = Math.min(15, +l.windows_count);
    return { ...b, ...extra };
  },
  async call(e, body) {
    const x = await jfetch(AL_URL, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
    const j = x.j || {}; const safe = { ...body, key: "(hidden)" };
    return { j, raw: x.raw, req: safe, ok: j.success === true, price: parseFloat(j.payout) || 0, status: j.success === true ? "success" : j.success === false ? "rejected" : `HTTP ${x.http}`,
      error: j.error ? String(j.error) : "" };
  },
  async ping(e, l) { const x = await this.call(e, this.body(e, l, "ping", { last4: String(l.phone || "").slice(-4) })); return { ok: x.ok && !!x.j.pingId, price: x.price, token: x.j.pingId || "", status: x.status, error: x.error, req: x.req, raw: x.raw }; },
  async post(e, l, p) {
    const x = await this.call(e, this.body(e, l, "post", { pingId: p.token, address: l.address || "", phone: l.phone, email: l.email }));
    return { ok: x.ok, price: x.price || p.price, status: x.status, error: x.error, req: x.req, raw: x.raw };
  },
};

// ------------------------------------------------------------------ Demo Buyer — answers TEST publisher traffic only, never a real company
const demo = {
  id: "demo", name: "Demo Buyer", verticals: ["roofing", "windows", "bath", "siding", "hvac", "plumbing", "pest"], internal: true,
  configured: () => true, live: () => false, eligible: (l) => (/^000/.test(l.zip || "") ? "No coverage in this ZIP (demo)" : ""),
  // Logs the same full message a real buyer would get, so the Lead Desk shows exactly what would be sent. Nothing leaves our system.
  pingBody: (l) => ({ mode: "ping", vertical: l.vertical, project: l.project, material: l.material || "", timeframe: l.timeframe || "", homeowner: "yes",
    zip: l.zip, city: l.city, state: l.state, ip_address: l.ip_address || "", landing_page: l.landing_page || "", trustedform_cert_url: l.xxTrustedFormCertUrl || "",
    jornaya_leadid: l.universal_leadid || "", consent_text: String(l.consent_text || "").slice(0, 300), source: l.pub_id ? "publisher" : (l.source || "site"), sub_id: l.sub_id || l.utm_campaign || "" }),
  async ping(e, l) {
    const base = { roofing: 38, windows: 30, bath: 28, siding: 55, hvac: 32, plumbing: 26, pest: 22 }[l.vertical] || 25, req = this.pingBody(l);
    if (/^000/.test(l.zip || "")) return { ok: false, price: 0, status: "rejected", error: "No coverage in this ZIP (demo)", req, raw: '{"status":"rejected","reason":"no coverage"}' };
    const price = Math.round((base + (parseInt(String(l.zip).slice(-2), 10) % 7)) * 100) / 100, token = "DEMO-" + crypto.randomUUID().slice(0, 8);
    return { ok: true, price, token, status: "success", error: "", req, raw: JSON.stringify({ status: "success", bid: price, ping_id: token }) };
  },
  async post(e, l, p) {
    const req = { ...this.pingBody(l), mode: "post", ping_id: p.token, first_name: l.first_name, last_name: l.last_name, phone: l.phone, email: l.email,
      address: l.address || "", best_time_to_call: l.best_time_to_call || "anytime", lead_id: l.lead_id || "" };
    if (/reject/i.test(l.email || "")) return { ok: false, price: 0, status: "rejected", error: "Rejected on purpose (email contains 'reject')", req, raw: '{"status":"rejected"}' };
    return { ok: true, price: p.price, status: "success", error: "", req, raw: JSON.stringify({ status: "accepted", price: p.price, ping_id: p.token }) };
  },
};


// ------------------------------------------------------------------ Test buyer (mirror) — answers a TEST publisher with a real buyer's rules, never contacts that buyer
// For a test publisher mapped to e.g. loanbright, "Test buyer · LoanBright rules" builds the exact ping and post LoanBright would receive,
// checks every field against LoanBright's spec, and accepts only if all checks pass. Prices are simulated. Nothing leaves our system.
const okIP = (v) => /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]{3,45}$/i.test(String(v || ""));
const RULES = {
  loanbright: {
    ping: (r) => [
      ["Property_Zip", /^\d{5}$/.test(r.Property_Zip || ""), "5-digit ZIP"],
      ["Property_City", !!r.Property_City, "city (we fill it from the ZIP)"],
      ["Property_State", /^[A-Z]{2}$/.test(r.Property_State || ""), "2-letter state"],
      ["Property_Owner", r.Property_Owner === "Yes", "homeowner"],
      ["Roof_Material", ["Asphalt Shingles", "Metal", "Clay Tile", "Cement Tile", "Slate", "Wood Shake", "Other or Unknown"].includes(r.Roof_Material), "allowed material"],
      ["Roof_Task", /( - (Repair|Install or Replace)|Install or Replace|Repair)$/.test(r.Roof_Task || ""), "allowed roof task"],
      ["IP_Address", okIP(r.IP_Address), "consumer IP"],
      ["Landing_Page", /^https?:\/\//.test(r.Landing_Page || ""), "landing page URL"],
      ["Active_Prospect_URL", /^https:\/\/cert\.trustedform\.com\/[a-f0-9]{20,}/i.test(r.Active_Prospect_URL || ""), "TrustedForm certificate"],
    ],
    post: (r) => [
      ["First_Name", /^[A-Za-z][A-Za-z' .-]{0,59}$/.test(r.First_Name || ""), "first name, letters only"],
      ["Last_Name", /^[A-Za-z][A-Za-z' .-]{0,59}$/.test(r.Last_Name || ""), "last name, letters only"],
      ["Primary_Phone", /^[2-9]\d{2}[2-9]\d{6}$/.test(r.Primary_Phone || ""), "10-digit US phone"],
      ["Email", /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(r.Email || ""), "valid email"],
      ["Property_Address", /\d/.test(r.Property_Address || "") && (r.Property_Address || "").length >= 5, "street address with number"],
      ["Tcpa_Language", (r.Tcpa_Language || "").length >= 30, "consent text sent"],
      ["Tcpa_Language names HomeProRadar", /homeproradar/i.test(r.Tcpa_Language || ""), "consent names HomeProRadar"],
      ["Active_Prospect_URL", /^https:\/\/cert\.trustedform\.com\/[a-f0-9]{20,}/i.test(r.Active_Prospect_URL || ""), "TrustedForm certificate"],
    ],
  },
};
const PRICE = { roofing: 38, windows: 30, hvac: 32, plumbing: 26, pest: 22 };
// Publisher-facing names for failed checks: always OUR field names, never a buyer's own schema
const OUR_NAME = { Property_Zip: "zip", Property_City: "zip (city)", Property_State: "zip (state)", Property_Owner: "homeowner", Roof_Material: "roof_material", Roof_Task: "project",
  IP_Address: "ip_address", Landing_Page: "landing_page_url", Active_Prospect_URL: "trustedform_cert_url", First_Name: "first_name", Last_Name: "last_name", Primary_Phone: "phone",
  Email: "email", Property_Address: "address", Tcpa_Language: "tcpa_consent_text", "Tcpa_Language names HomeProRadar": "tcpa_consent_text must name HomeProRadar" };
const ours = (bad) => [...new Set(bad.map((c) => OUR_NAME[c.field] || "lead data"))].join(", ");
function mirrorOf(real) {
  const rules = RULES[real.id];
  const run = (list) => { const checks = list.map(([field, ok, need]) => ({ field, ok: !!ok, need })); return { checks, bad: checks.filter((c) => !c.ok) }; };
  const testEnv = (e) => ({ ...e, [FLAG[real.id]]: "0" });   // build the body exactly as in test (SRC "Test"), never live
  return {
    id: "test:" + real.id, name: `Test buyer · ${real.name} rules`, verticals: real.verticals, internal: true, mirrorOf: real.id,
    configured: () => true, live: () => false,
    eligible: (l, e) => real.eligible(l, e),
    async ping(e, l) {
      const E = testEnv(e), req = real.base ? { ...real.base(E, l), Mode: "ping", Active_Prospect_URL: l.xxTrustedFormCertUrl || "" } : (demo.pingBody(l));
      const { checks, bad } = rules ? run(rules.ping(req)) : { checks: [], bad: [] };
      if (bad.length) return { ok: false, price: 0, status: "rejected", error: "Failed buyer checks: " + ours(bad), checks, req, raw: JSON.stringify({ status: "rejected", failed: bad.map((c) => c.field) }) };
      const price = Math.round(((PRICE[l.vertical] || 25) + (parseInt(String(l.zip).slice(-2), 10) % 7)) * 100) / 100, token = "TEST-" + crypto.randomUUID().slice(0, 8);
      return { ok: true, price, token, status: "success", error: "", simulated: true, checks, req, raw: JSON.stringify({ status: "match", id: token, price, simulated: true }) };
    },
    async post(e, l, p) {
      const E = testEnv(e);
      const req = real.base ? { ...real.base(E, l), Mode: "post", Lead_ID: p.token, First_Name: l.first_name, Last_Name: l.last_name, Email: l.email, Primary_Phone: l.phone,
        Property_Address: l.address || "", Active_Prospect_URL: l.xxTrustedFormCertUrl || "", Tcpa_Language: String(l.consent_text || "").replace(/\s+/g, " ").slice(0, 255) } : {};
      const { checks, bad } = rules ? run(rules.post(req)) : { checks: [], bad: [] };
      if (bad.length || /reject/i.test(l.email || "")) return { ok: false, price: 0, status: "rejected", error: bad.length ? "Failed buyer checks: " + ours(bad) : "Rejected on purpose (email contains 'reject')", checks, req, raw: JSON.stringify({ status: "rejected" }) };
      return { ok: true, price: p.price, status: "success", error: "", simulated: true, checks, req, raw: JSON.stringify({ status: "accepted", price: p.price, simulated: true }) };
    },
  };
}

export const BUYERS = [loanbright, connatria, alpine];
export const ALL_BUYERS = [loanbright, connatria, alpine, demo];
export const byId = (id) => ALL_BUYERS.find((b) => b.id === id) || (/^test:/.test(id || "") && BUYERS.find((b) => "test:" + b.id === id) ? mirrorOf(BUYERS.find((b) => "test:" + b.id === id)) : undefined);
const FLAG = { loanbright: "SBB_LIVE", connatria: "CONNATRIA_LIVE", alpine: "ALPINE_LIVE" };

/** Can this buyer be switched to live? ("" = yes, otherwise the reason) */
export function liveBlock(b, env) {
  if (!b.configured(env)) return "keys missing in Cloudflare";
  if (b.id === "loanbright" && (!env.SBB_SRC || env.SBB_SRC === "Test")) return "set SBB_SRC to LoanBright's live SRC in Cloudflare first";
  return "";
}
/** Buyer modes from the dashboard (settings table): paused | test | live. Falls back to env flags. */
export async function loadModes(env) {
  const m = {};
  for (const b of BUYERS) m[b.id] = env[`${b.id.toUpperCase()}_OFF`] === "1" ? "paused" : env[FLAG[b.id]] === "1" ? "live" : "test";
  if (env.LEADS_DB) {
    try { const rows = (await env.LEADS_DB.prepare("SELECT k, v FROM settings WHERE k LIKE 'mode:%' OR k LIKE 'min:%'").all()).results;
      for (const r of rows) { const [t, id] = r.k.split(":"); if (t === "mode") m[id] = r.v; else m["min:" + id] = r.v; } } catch {}
  }
  for (const b of BUYERS) if (m[b.id] === "live" && liveBlock(b, env)) m[b.id] = "test";   // never live without what live needs
  return m;
}
/** env copy where each buyer's live flag matches its mode */
export function envWith(env, modes) {
  const E = { ...env };
  for (const b of BUYERS) { E[FLAG[b.id]] = modes[b.id] === "live" ? "1" : "0"; if (modes["min:" + b.id]) E[`${b.id.toUpperCase()}_MIN_PRICE`] = modes["min:" + b.id]; }
  return E;
}

/** Which buyers get this lead. opts: { only, modes, testOnly (test publisher), demo (include Demo Buyer) } */
export function pick(env, lead, opts, attempts) {
  const modes = opts.modes || {};
  if (opts.mirror && opts.mirror.length) {   // test publisher mapped to buyers: their test buyers (real rules, nothing sent)
    const out = [];
    for (const id of opts.mirror) { const real = BUYERS.find((b) => b.id === id); if (!real) continue; const m = mirrorOf(real);
      if (!real.verticals.includes(lead.vertical)) { attempts.push({ buyer: m.id, name: m.name, live: 0, stage: "skip", status: "skipped", price: 0, error: `${real.name} does not buy ${lead.vertical}` }); continue; }
      const why = m.eligible(lead, env); if (why) attempts.push({ buyer: m.id, name: m.name, live: 0, stage: "skip", status: "skipped", price: 0, error: why }); else out.push(m); }
    return out;
  }
  let list = opts.only === "demo" ? [] : BUYERS.filter((b) => (!opts.only || b.id === opts.only) && b.configured(env) && b.verticals.includes(lead.vertical));
  list = list.filter((b) => {
    const m = modes[b.id] || "test";
    if (m === "paused") { attempts.push({ buyer: b.id, name: b.name, live: 0, stage: "skip", status: "skipped", price: 0, error: "paused on dashboard" }); return false; }
    if (opts.testOnly && m === "live") return false;             // test traffic never reaches a live buyer
    if (opts.liveOnly && m !== "live") return false;             // live publisher traffic only goes to live buyers
    if (opts.allow && opts.allow.length && !opts.allow.includes(b.id)) return false;   // publisher mapped to named buyers only
    return true;
  });
  if (opts.only === "demo" || (opts.demo && !opts.only)) list.push(demo);
  const active = [];
  for (const b of list) { const why = b.eligible(lead, env); if (why) attempts.push({ buyer: b.id, name: b.name, live: b.live(env) ? 1 : 0, stage: "skip", status: "skipped", price: 0, error: why }); else active.push(b); }
  return active;
}

/** How a publisher's traffic is routed, by its mode:
 *  test  = mapped to buyers → their Test buyers (same rules, nothing sent, prices simulated); not mapped → Demo Buyer
 *  live  = the mapped live buyers only (blank map = every live buyer for the category) */
export function pubAllow(pub) { return String(pub.buyers || "").split(",").map((s) => s.trim()).filter(Boolean); }
export async function pubRoute(env, pub) {
  const modes = await loadModes(env), allow = pubAllow(pub);
  if (pub.mode === "live") return { modes, opts: { liveOnly: true, allow: allow.length ? allow : ["__none__"], modes } };   // live with no buyer mapped sells to nobody (never "everyone")
  if (allow.length) return { modes, opts: { mirror: allow, modes } };
  return { modes, opts: { only: "demo", testOnly: true, demo: true, modes } };
}

/** Circuit breaker: a buyer that errors or times out 5 times in 10 minutes is skipped for 5 minutes (and an alert goes out). */
const CB = { fails: 5, window: 10 * 60000, pause: 5 * 60000 };
async function cbGet(env, id) { try { const r = await env.LEADS_DB.prepare("SELECT v FROM settings WHERE k=?1").bind("cb:" + id).first(); return r ? JSON.parse(r.v) : null; } catch { return null; } }
async function cbSet(env, id, s) { try { await env.LEADS_DB.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES (?1, ?2)").bind("cb:" + id, JSON.stringify(s)).run(); } catch {} }
async function cbRecord(env, b, failed) {
  if (!env.LEADS_DB || b.internal) return;
  const now = Date.now(), s = (await cbGet(env, b.id)) || { n: 0, first: now, open_until: 0 };
  if (!failed) { if (s.n) await cbSet(env, b.id, { n: 0, first: now, open_until: 0 }); return; }
  if (now - s.first > CB.window) { s.n = 0; s.first = now; }
  s.n++;
  if (s.n >= CB.fails && s.open_until < now) {
    s.open_until = now + CB.pause; s.n = 0; s.first = now;
    try { const { alert } = await import("./alerts.js"); await alert(env, "cb:" + b.id, `${b.name} is not answering`, `${b.name} failed or timed out ${CB.fails} times in 10 minutes. We are skipping it for 5 minutes, then trying again automatically.`, 30); } catch {}
  }
  await cbSet(env, b.id, s);
}
export async function circuitState(env) { const out = {}; for (const b of BUYERS) { const s = await cbGet(env, b.id); out[b.id] = s && s.open_until > Date.now() ? s.open_until : 0; } return out; }

/** Step 1 for everyone: ping all chosen buyers at once. Returns offers sorted best first. */
export async function pingAll(env0, lead, opts = {}) {
  const modes = opts.modes || await loadModes(env0), env = envWith(env0, modes), attempts = [];
  let active = pick(env, lead, { ...opts, modes }, attempts);
  if (env0.LEADS_DB) {
    const keep = [];
    for (const b of active) { const s = !b.internal && await cbGet(env0, b.id);
      if (s && s.open_until > Date.now()) attempts.push({ buyer: b.id, name: b.name, live: b.live(env) ? 1 : 0, stage: "skip", status: "skipped", price: 0, error: "buyer skipped for a few minutes after repeated errors" });
      else keep.push(b); }
    active = keep;
  }
  const pings = await Promise.all(active.map(async (b) => {
    const t0 = Date.now(); let r;
    try { r = await b.ping(env, lead); } catch (e) { r = { ok: false, price: 0, status: "error", error: String(e).slice(0, 200) }; }
    const a = { buyer: b.id, name: b.name, live: b.live(env) ? 1 : 0, stage: "ping", ms: Date.now() - t0, ts: t0, ...r }; attempts.push(a);
    await cbRecord(env0, b, r.status === "error" || /timeout|abort|timed out|fetch failed/i.test(String(r.error || ""))); return a;
  }));
  const offers = pings.filter((a) => a.ok && a.price >= (parseFloat(env[`${a.buyer.toUpperCase()}_MIN_PRICE`] || "0") || 0)).sort((x, y) => y.price - x.price);
  for (const a of pings) if (a.ok && !offers.includes(a)) a.error = `bid ${a.price} below minimum`;
  return { env, modes, attempts, offers, active: active.length };
}

/** Step 2: post to the best offer; fall back to the next best on rejection. */
export async function postBest(env, lead, offers, attempts) {
  for (const a of offers) {
    const b = byId(a.buyer), t0 = Date.now(); let r;
    try { r = await b.post(env, lead, a); } catch (e) { r = { ok: false, price: 0, status: "error", error: String(e).slice(0, 200) }; }
    const p = { buyer: b.id, name: b.name, live: b.live(env) ? 1 : 0, stage: "post", ms: Date.now() - t0, ts: t0, ...r }; attempts.push(p);
    if (r.ok) return { sold: true, buyer: b.id, name: b.name, price: r.price || a.price, live: p.live, attempts };
  }
  return { sold: false, buyer: "", name: "", price: 0, live: 0, attempts, reason: offers.length ? "all posts rejected" : "" };
}

/** Our own forms: ping everyone, post to the best. (only = test runner for one buyer) */
export async function sell(env0, lead, only, opts = {}) {
  const P = await pingAll(env0, lead, { only, ...opts });
  if (!P.offers.length) {
    const reason = P.attempts.length ? P.attempts.map((a) => `${a.name}: ${a.error || a.status}`).join("; ") : "no buyer for this vertical";
    return { sold: false, buyer: "", name: "", price: 0, live: 0, attempts: P.attempts, reason };
  }
  return postBest(P.env, lead, P.offers, P.attempts);
}
