/**
 * Buyer ping taps: TrackDrive pings a buyer through us, we forward it unchanged and log the answer.
 * TrackDrive buyer "Remote URL" = https://api.homeproradar.com/api/tap/<slug>  + the same query string the buyer's URL had.
 * Only the buyer's base URL lives here. Keys/secrets stay in TrackDrive: its headers and query string are forwarded on every ping, never stored.
 * paths: where the bid, the yes/no, the reason and the required call length sit in that buyer's answer (first match wins; a.b = nested, buyers.0.x = first item).
 */
export const TAPS = {
  "cs-hvac": { buyer: "CallScaler", trade: "hvac", paused: false,   // Ankush Dec 10: CallScaler back on as an HVAC buyer (on/off button: console → Controls)
    target: "https://v3.callscaler.com/api/v1/rtb/ping/cdb6b7cf-9dc3-4633-baa7-c72933a758b7",
    paths: { bid: ["bid"], ok: ["accepted"], reason: ["reason"], detail: ["detail"], dur: ["min_duration_seconds"] } },
  // "soleo-hvac":    { buyer: "Soleo", trade: "hvac",    target: "https://…", paths: { … } },   // added once we have Soleo's ping URL
  // "soleo-roofing": { buyer: "Soleo", trade: "roofing", target: "https://…", paths: { … } },
};
export const TOKEN_SLUG = { cdb6b7cf: "cs-hvac" };   // rows logged by the first CallScaler tap (/api/rtbout/<token>)
const DEF = { bid: ["bid", "payout", "price", "revenue", "amount", "data.bid", "data.payout", "result.bid", "buyers.0.payout", "buyers.0.bid"],
  ok: ["accepted", "success", "data.accepted", "result.accepted"], reason: ["reason", "error", "message", "data.reason"], detail: ["detail", "errors.0"], dur: ["min_duration_seconds", "duration", "data.duration"] };
const get = (o, path) => path.split(".").reduce((a, p) => (a == null ? a : a[p]), o);
const pick = (o, ks) => { for (const k of ks || []) { const v = get(o, k); if (v !== undefined && v !== null && v !== "") return v; } return undefined; };
let ready = false;
async function log(env, row) {
  const db = env.LEADS_DB; if (!db) return;
  try {
    if (!ready) { await db.prepare("CREATE TABLE IF NOT EXISTS rtb_out (ts INTEGER, trade TEXT, token TEXT, zip TEXT, caller4 TEXT, status INTEGER, accepted INTEGER, bid REAL, reason TEXT, min_dur INTEGER, ms INTEGER, resp TEXT)").run();
      await db.prepare("CREATE INDEX IF NOT EXISTS rtb_out_ts ON rtb_out (ts)").run(); ready = true; }
    await db.prepare("INSERT INTO rtb_out VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)").bind(row.ts, row.trade, row.token, row.zip, row.caller4, row.status, row.accepted ? 1 : 0, row.bid, row.reason, row.min_dur, row.ms, row.resp).run();
  } catch {}
}
const DROP = /^(host|content-length|cookie|connection|accept-encoding|cf-|x-forwarded|x-real-ip|true-client-ip)/i;
/** Forward one ping to the buyer exactly as TrackDrive sent it, return the buyer's answer as-is, log it in the background. */
export async function passThrough({ request, env, waitUntil }, slug, target, trade, paths) {
  const { isOn } = await import("./switches.js");
  if (TAPS[slug] && !(await isOn(env, "tap:" + slug))) return new Response(JSON.stringify({ accepted: false, reason: "paused" }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });   // switched off in the console: TrackDrive gets a plain no, nothing is forwarded or logged
  const t0 = Date.now(), u = new URL(request.url), body = request.method === "GET" ? undefined : await request.text();
  const h = {}; for (const [k, v] of request.headers) if (!DROP.test(k)) h[k] = v;
  let status = 0, text = "", ctype = "application/json";
  try { const r = await fetch(target + (u.search || ""), { method: request.method, headers: h, body }); status = r.status; text = await r.text(); ctype = r.headers.get("content-type") || ctype; }
  catch { status = 502; text = JSON.stringify({ accepted: false, reason: "upstream_error" }); }
  const ms = Date.now() - t0, P = { ...DEF, ...(paths || {}) };
  let req = {}, res = {};
  try { req = JSON.parse(body || "{}"); } catch { req = Object.fromEntries(new URLSearchParams(body || "")); }
  for (const [k, v] of u.searchParams) if (!(k in req)) req[k] = v;
  try { res = JSON.parse(text); } catch {}
  const okv = pick(res, P.ok), bidv = +pick(res, P.bid) || null;
  const acc = okv === true || okv === "true" || okv === 1 || /^(accepted|ok|success)$/i.test(String(okv || "")) || (okv === undefined && bidv > 0);
  const why = acc ? "" : String(pick(res, P.reason) || (status >= 400 ? "http_" + status : "no_bid"));
  const det = pick(res, P.detail);
  const row = { ts: t0, trade, token: slug, zip: String(pick(req, ["zip", "zip_code", "zipcode", "postal_code", "caller_zip"]) || "").slice(0, 5),
    caller4: String(pick(req, ["caller", "caller_id", "phone", "callerid", "ani", "CID"]) || "").replace(/\D/g, "").slice(-4), status, accepted: acc, bid: acc ? bidv : null,
    reason: (why + (det && !acc ? ": " + (typeof det === "string" ? det : JSON.stringify(det)) : "")).slice(0, 140), min_dur: +pick(res, P.dur) || null, ms,
    resp: JSON.stringify(Object.fromEntries(Object.entries(res).filter(([k]) => !/phone|number|caller|did/i.test(k)))).slice(0, 300) };
  const p = log(env, row); waitUntil ? waitUntil(p) : await p;
  return new Response(text, { status: status || 502, headers: { "content-type": ctype, "cache-control": "no-store" } });
}
